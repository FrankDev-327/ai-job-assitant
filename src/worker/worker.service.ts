import { Injectable, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { RabbitmqService, MATCH_QUEUE } from '../rabbitmq/rabbitmq.service';
import { AiService } from '../ai/ai.service';
import { CandidatesService } from '../candidates/candidates.service';
import { SocketsGateway } from '../sockets/sockets.gateway';
import { JobsService } from '../jobs/jobs.service';

@Injectable()
export class WorkerService implements OnModuleInit {
  private pool: Pool;

  constructor(
    private readonly rabbitmqService: RabbitmqService,
    private readonly aiService: AiService,
    private readonly candidatesService: CandidatesService,
    private readonly jobsService: JobsService,
    private readonly socketsGateway: SocketsGateway,
  ) {
    this.pool = new Pool({
      connectionString: 'postgresql://jobboard:jobboard@localhost:5432/jobboard',
    });
  }

  async onModuleInit() {
    await this.rabbitmqService.consume(MATCH_QUEUE, async (message) => {
      await this.processMatch(message.matchId, message.jobId, message.candidateId);
    });

    console.log('Worker listening on', MATCH_QUEUE);
  }

  private async processMatch(matchId: number, jobId: number, candidateId: number) {
    console.log(`Processing match ${matchId} (job ${jobId}, candidate ${candidateId})`);

    try {
    const job = await this.jobsService.getJob(jobId);
    const candidate = await this.candidatesService.getCandidate(candidateId);

    const prompt = `Job Title: ${job.title}
        Job Description: ${job.description}
        Required Tags: ${job.tags.join(', ')}

        Candidate CV:
        ${candidate.cv_text}

        Score how well this candidate matches this job from 0-100.
        Return ONLY valid JSON in this exact format, no markdown, no explanation outside the JSON:
        {"score": number, "reasoning": "short explanation in 1-2 sentences"}`
    ;

      const response = await this.aiService.chat(prompt);
      if(!response) return false;
      const result = this.extractMatchResult(response);

      await this.pool.query(
        `UPDATE matches
         SET status = 'completed', score = $1, reasoning = $2, completed_at = NOW()
         WHERE id = $3`,
        [result.score, result.reasoning, matchId],
      );

      console.log(`Match ${matchId} completed — score: ${result.score}`);
      this.socketsGateway.notifyMatchComplete(matchId, {
        status: 'completed',
        score: result.score,
        reasoning: result.reasoning,
      });
    } catch (err) {
      console.error(`Match ${matchId} failed:`, (err as Error).message);

      await this.pool.query(
        `UPDATE matches SET status = 'failed', completed_at = NOW() WHERE id = $1`,
        [matchId],
      );
    }
  }

  private extractMatchResult(raw: string): { score: number; reasoning: string } {
    if (!raw) {
      return { score: 0, reasoning: 'Model returned an empty response' };
    }

    const clean = raw.replace(/```json|```/g, '').trim();
    const match = clean.match(/\{[\s\S]*?\}/);

    if (!match) {
      console.warn('No JSON object found in match response:', raw.slice(0, 200));
      return { score: 0, reasoning: 'Could not parse model response' };
    }

    try {
      const parsed = JSON.parse(match[0]);
      return {
        score: typeof parsed.score === 'number' ? parsed.score : 0,
        reasoning: typeof parsed.reasoning === 'string' ? parsed.reasoning : 'No reasoning provided',
      };
    } catch (err) {
      console.warn('Failed to parse match JSON:', match[0], (err as Error).message);
      return { score: 0, reasoning: 'Could not parse model response' };
    }
  }
}
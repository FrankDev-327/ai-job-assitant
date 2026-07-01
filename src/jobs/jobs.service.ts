import { Injectable, NotFoundException } from '@nestjs/common';
import { Pool } from 'pg';
import { AiService } from '../ai/ai.service';
import { CandidatesService } from '../candidates/candidates.service';
import { RabbitmqService, MATCH_QUEUE } from '../rabbitmq/rabbitmq.service';

@Injectable()
export class JobsService {
  private pool: Pool;

  constructor(private readonly aiService: AiService, 
    private readonly candidatesService: CandidatesService,
    private readonly rabbitmqService: RabbitmqService,
  ) {
    this.pool = new Pool({
      connectionString:
        'postgresql://jobboard:jobboard@localhost:5432/jobboard',
    });
  }

  async createJob(title: string, company: string, description: string) {
    const tags = await this.aiService.generateTags(description);
    const embedding = await this.aiService.generateEmbedding(
      `${title} ${description}`,
    );

    // serialize vector manually — pgvector format is just '[n1,n2,n3,...]'
    const vector = `[${embedding.join(',')}]`;

    const result = await this.pool.query(
      `INSERT INTO jobs (title, company, description, tags, embedding)
       VALUES ($1, $2, $3, $4, $5::vector)
       RETURNING id, title, company, tags`,
      [title, company, description, tags, vector],
    );

    return result.rows[0];
  }

  async searchJobs(query: string, limit = 5) {
    const queryEmbedding = await this.aiService.generateEmbedding(query);
    const vector = `[${queryEmbedding.join(',')}]`;

    const result = await this.pool.query(
      `SELECT id, title, company, tags, 
              1 - (embedding <=> $1::vector) AS similarity
      FROM jobs
      ORDER BY embedding <=> $1::vector
      LIMIT $2`,
      [vector, limit],
    );

    return result.rows;
  }

  async getJob(id: number) {
    const result = await this.pool.query(
      `SELECT id, title, company, description, tags FROM jobs WHERE id = $1`,
      [id],
    );
    return result.rows[0];
  }

/*async matchCandidate(jobId: number, candidateId: number) {
  const job = await this.getJob(jobId);
  const candidate = await this.candidatesService.getCandidate(candidateId);

  if (!job || !candidate) {
    throw new NotFoundException('Job or candidate not found');
  }

  const prompt = `Job Title: ${job.title}
  Job Description: ${job.description}
  Required Tags: ${job.tags.join(', ')}

  Candidate CV:
  ${candidate.cv_text}
  
  Score how well this candidate matches this job from 0-100.
  Return ONLY valid JSON in this exact format, no markdown, no explanation outside the JSON:
  {"score": number, "reasoning": "short explanation in 1-2 sentences"}`;

  const response = await this.aiService.chat(prompt);
  if(!response) throw new NotFoundException('Error from ai generating chat response')

  const result = this.extractMatchResult(response);

  return {
    job: { id: job.id, title: job.title },
    candidate: { id: candidate.id, name: candidate.name },
    ...result,
  };
}*/


async requestMatch(jobId: number, candidateId: number) {
    // verify both exist before queuing
    const job = await this.getJob(jobId);
    const candidate = await this.candidatesService.getCandidate(candidateId);

    if (!job || !candidate) {
      throw new Error('Job or candidate not found');
    }

    // create the pending match record immediately
    const result = await this.pool.query(
      `INSERT INTO matches (job_id, candidate_id, status)
       VALUES ($1, $2, 'pending')
       RETURNING id, status`,
      [jobId, candidateId],
    );

    const match = result.rows[0];

    // publish to the queue — worker will pick this up async
    await this.rabbitmqService.publish(MATCH_QUEUE, {
      matchId: match.id,
      jobId,
      candidateId,
    });

    return { matchId: match.id, status: match.status };
}

async getMatch(matchId: number) {
  const result = await this.pool.query(
    `SELECT id, job_id, candidate_id, status, score, reasoning, created_at, completed_at
      FROM matches WHERE id = $1`,
    [matchId],
  );

  return result.rows[0];
}

private extractMatchResult(raw: string): { score: number; reasoning: string } {
  if (!raw) {
    return { score: 0, reasoning: 'Model returned an empty response' };
  }

  let clean = raw.replace(/```json|```/g, '').trim();

  // find the first { ... } block, ignore any rambling text before/after it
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

import { Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AiService } from '../ai/ai.service';

@Injectable()
export class CandidatesService {
    private pool: Pool;

  constructor(private readonly aiService: AiService) {
    this.pool = new Pool({
      connectionString: 'postgresql://jobboard:jobboard@localhost:5432/jobboard',
    });
  }

  async createCandidate(name: string, email: string, cvText: string) {
    const embedding = await this.aiService.generateEmbedding(cvText);
    const vector = `[${embedding.join(',')}]`;

    const result = await this.pool.query(
      `INSERT INTO candidates (name, email, cv_text, cv_embedding)
       VALUES ($1, $2, $3, $4::vector)
       RETURNING id, name, email`,
      [name, email, cvText, vector],
    );

    return result.rows[0];
  }

  async getCandidate(id: number) {
    const result = await this.pool.query(
      `SELECT id, name, email, cv_text FROM candidates WHERE id = $1`,
      [id],
    );
    return result.rows[0];
  }
}

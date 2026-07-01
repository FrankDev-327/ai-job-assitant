import { Injectable } from '@nestjs/common';
import OpenAI from 'openai';
import { RedisService } from '../redis/redis.service';

@Injectable()
export class AiService {
  private client: OpenAI;

  constructor(private readonly redisService: RedisService) {
    this.client = new OpenAI({
      baseURL: 'http://localhost:11434/v1/',
      apiKey: 'ollama',
    });
  }

  async chat(userMessage: string): Promise<string | null> {
    const response = await this.client.chat.completions.create({
      model: 'llama3.1:8b',
      messages: [
        { role: 'system', content: 'You are a helpful assistant.' },
        { role: 'user', content: userMessage },
      ],
    });

    return response.choices[0].message.content;
  }

  async generateEmbedding(text: string): Promise<number[]> {
    const cacheKey = `emb:${await this.redisService.hash(text)}`;

    const cached = await this.redisService.get(cacheKey);
    if (cached) {
      console.log('Cache hit for embedding:', cacheKey);
      return JSON.parse(cached);
    }

    const response = await this.client.embeddings.create({
      model: 'nomic-embed-text',
      input: text,
    });

    const embedding = response.data[0].embedding;
    await this.redisService.set(cacheKey, JSON.stringify(embedding));
    return embedding;
  }

  async generateTags(jobDescription: string): Promise<string[]> {
    const cacheKey = `tags:${await this.redisService.hash(jobDescription)}`;
    const cached = await this.redisService.get(cacheKey);
    if (cached) {
      console.log('Cache hit for tags:', cacheKey);
      return JSON.parse(cached);
    }

    const response = await this.client.chat.completions.create({
      model: 'llama3.1:8b',
      messages: [
        {
          role: 'system',
          content: `You are a technical recruiter. Extract relevant tech skills and tags from job descriptions.
        Return ONLY a JSON array of strings. No explanation, no markdown, no extra text.
        Example output: ["NestJS", "PostgreSQL", "Docker", "TypeScript"]`,
        },
        {
          role: 'user',
          content: `Extract tags from this job description:\n\n${jobDescription}`,
        },
      ],
    });

    const raw = response.choices[0].message.content?.trim();

    if (!raw) {
      console.warn('Empty response from model, returning empty tags');
      return [];
    }

    const tags = this.extractJsonArray(raw);
    await this.redisService.set(cacheKey, JSON.stringify(tags));
    return tags;
  }

  private extractJsonArray(raw: string): string[] {
    // strip markdown code fences if present
    let clean = raw.replace(/```json|```/g, '').trim();

    // the model sometimes adds text before/after the array —
    // find the actual [ ... ] block and ignore everything else
    const match = clean.match(/\[[\s\S]*\]/);

    if (!match) {
      console.warn('No JSON array found in model response:', raw);
      return [];
    }

    try {
      const parsed = JSON.parse(match[0]);
      if (!Array.isArray(parsed)) {
        console.warn('Parsed JSON is not an array:', parsed);
        return [];
      }
      return parsed.filter((tag) => typeof tag === 'string');
    } catch (err) {
      console.warn(
        'Failed to parse JSON array:',
        match[0],
        (err as Error).message,
      );
      return [];
    }
  }
}

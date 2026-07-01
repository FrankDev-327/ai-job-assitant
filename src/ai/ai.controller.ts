import { Controller, Post, Body } from '@nestjs/common';
import { AiService } from './ai.service';

@Controller('ai')
export class AiController {
  constructor(private readonly aiService: AiService) {}

  @Post('chat')
  async chat(@Body() body: { message: string }) {
    const response = await this.aiService.chat(body.message);
    return { response };
  }

  @Post('tags')
  async generateTags(@Body() body: { description: string }) {
    const tags = await this.aiService.generateTags(body.description);
    return { tags };
  }

  @Post('embed')
  async embed(@Body() body: { text: string }) {
    const embedding = await this.aiService.generateEmbedding(body.text);
    return { dimensions: embedding.length, sample: embedding.slice(0, 5) };
  }
}

import { Controller, Post, Body } from '@nestjs/common';
import { CandidatesService } from './candidates.service';

@Controller('candidates')
export class CandidatesController {
  constructor(private readonly candidatesService: CandidatesService) {}

  @Post()
  async createCandidate(
    @Body() body: { name: string; email: string; cvText: string },
  ) {
    return this.candidatesService.createCandidate(body.name, body.email, body.cvText);
  }
}
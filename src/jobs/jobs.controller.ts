import { Controller, Post, Get, Body, Query, Param, ParseIntPipe } from '@nestjs/common';
import { JobsService } from './jobs.service';

@Controller('jobs')
export class JobsController {
  constructor(private readonly jobsService: JobsService) {}

  @Post()
  async createJob(
    @Body() body: { title: string; company: string; description: string },
  ) {
    return this.jobsService.createJob(
      body.title,
      body.company,
      body.description,
    );
  }

  @Get('search')
  async search(@Query('q') query: string) {
    return this.jobsService.searchJobs(query);
  }

  @Post(':jobId/match/:candidateId')
  async match(@Param('jobId') jobId: string, @Param('candidateId') candidateId: string,) {
    return this.jobsService.requestMatch(+jobId, +candidateId);
  }

  @Get('matches/:matchId')
  async getMatch(@Param('matchId', ParseIntPipe) matchId: number) {
    return this.jobsService.getMatch(matchId);
  }
}

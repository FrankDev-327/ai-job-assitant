import { Module } from '@nestjs/common';
import { JobsService } from './jobs.service';
import { AiModule } from '../ai/ai.module';
import { JobsController } from './jobs.controller';
import { RabbitmqModule } from '../rabbitmq/rabbitmq.module';
import { CandidatesModule } from '../candidates/candidates.module';

@Module({
  imports:[AiModule, CandidatesModule, RabbitmqModule],
  exports:[JobsService],
  providers: [JobsService],
  controllers: [JobsController]
})
export class JobsModule {}

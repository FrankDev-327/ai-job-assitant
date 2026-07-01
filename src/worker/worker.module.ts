import { Module } from '@nestjs/common';
import { WorkerService } from './worker.service';
import { RabbitmqModule } from '../rabbitmq/rabbitmq.module';
import { AiModule } from '../ai/ai.module';
import { CandidatesModule } from '../candidates/candidates.module';
import { JobsModule } from '../jobs/jobs.module';
import { SocketsModule } from '../sockets/sockets.module';

@Module({
  imports: [RabbitmqModule, AiModule, CandidatesModule, JobsModule, SocketsModule],
  providers: [WorkerService],
})
export class WorkerModule {}
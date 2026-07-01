import { Module } from '@nestjs/common';
import { AiModule } from './ai/ai.module';
import { JobsModule } from './jobs/jobs.module';
import { CandidatesModule } from './candidates/candidates.module';
import { RabbitmqModule } from './rabbitmq/rabbitmq.module';
import { WorkerModule } from './worker/worker.module';
import { SocketsModule } from './sockets/sockets.module';
import { RedisModule } from './redis/redis.module';

@Module({
  imports: [AiModule, JobsModule, CandidatesModule, RabbitmqModule, WorkerModule, SocketsModule, RedisModule],
  controllers: [],
  providers: [],
})
export class AppModule {}

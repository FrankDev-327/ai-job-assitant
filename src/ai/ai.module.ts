import { Module } from '@nestjs/common';
import { AiService } from './ai.service';
import { AiController } from './ai.controller';
import { RedisModule } from '../redis/redis.module';

@Module({
  imports: [RedisModule],
  exports: [AiService],
  providers: [AiService],
  controllers: [AiController],
})
export class AiModule {}

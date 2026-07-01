import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import * as amqp from 'amqp-connection-manager';
import { ChannelWrapper } from 'amqp-connection-manager';
import { ConsumeMessage } from 'amqplib';

export const MATCH_QUEUE = 'cv_match_queue';

@Injectable()
export class RabbitmqService implements OnModuleInit, OnModuleDestroy {
private connection!: amqp.AmqpConnectionManager;
private channelWrapper!: ChannelWrapper;

constructor() {}

async onModuleInit() {
    this.connection = amqp.connect(['amqp://jobboard:jobboard@localhost:5672']);

    this.channelWrapper = this.connection.createChannel({
      json: true,
      setup: (channel) => channel.assertQueue(MATCH_QUEUE, { durable: true }),
    });

    console.log('RabbitMQ connected, queue ready:', MATCH_QUEUE);
}

async onModuleDestroy() {
    await this.channelWrapper.close();
    await this.connection.close();
}

async publish(queue: string, message: Record<string, any>) {
    await this.channelWrapper.sendToQueue(queue, message, { persistent: true });
}

async consume(queue: string, handler: (msg: any) => Promise<void>) {
    await this.channelWrapper.addSetup((channel) =>
      channel.consume(queue, async (msg: ConsumeMessage | null) => {
        if (!msg) return;

        try {
          const content = JSON.parse(msg.content.toString());
          await handler(content);
          channel.ack(msg);
        } catch (err) {
          console.error('Error processing message:', (err as Error).message);
          channel.nack(msg, false, false);
        }
      }),
    );
  }
}
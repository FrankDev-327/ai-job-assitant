import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger } from '@nestjs/common';

@WebSocketGateway({
  cors: { origin: '*' }, // tighten this in real production
})
export class SocketsGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(SocketsGateway.name);

  handleConnection(client: Socket) {
    this.logger.log(`Client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  @SubscribeMessage('ping')
  handlePing(@ConnectedSocket() client: Socket) {
    return { event: 'pong', timestamp: Date.now() };
  }

  // Client calls this right after POST /jobs/:id/match/:id to start
  // listening for the result of that specific matchId.
  @SubscribeMessage('match:subscribe')
  handleSubscribe(
    @MessageBody() data: { matchId: number },
    @ConnectedSocket() client: Socket,
  ) {
    const room = `match:${data.matchId}`;
    client.join(room);
    this.logger.log(`Client ${client.id} subscribed to ${room}`);
    return { subscribed: room };
  }

  // Called by the worker when a match finishes processing.
  // Emits to a room named after the matchId, so only the client
  // who's actually waiting on that specific match receives it.
  notifyMatchComplete(matchId: number, result: { status: string; score: number; reasoning: string }) {
    this.server.to(`match:${matchId}`).emit('match:completed', {
      matchId,
      ...result,
    });
    this.logger.log(`Notified match:${matchId} completed`);
  }
}
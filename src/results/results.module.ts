import { Module } from '@nestjs/common';
import { ExamsModule } from '../exams/exams.module.js';
import { ResultsController } from './results.controller.js';
import { ResultsService } from './results.service.js';

@Module({
  imports: [ExamsModule],
  controllers: [ResultsController],
  providers: [ResultsService],
})
export class ResultsModule {}

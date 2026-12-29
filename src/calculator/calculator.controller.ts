import { Body, Controller, HttpCode, Logger, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { CONSUMER_TYPES, INDIAN_STATES } from '../common/catalog';
import { TEN_MINUTES } from '../common/rate-limit.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { DatabaseService } from '../database/database.service';
import { calculateSolar } from './subsidy';

// z.number() already rejects NaN and Infinity, so "abc" → "Enter a number".
const num = (min: number, max: number) =>
  z.coerce.number({ error: 'Enter a number' }).min(min, `Must be at least ${min}`).max(max, `Must be at most ${max}`);

export const calcSchema = z.object({
  state: z.enum(INDIAN_STATES, { error: 'Select a valid state' }).default('Odisha'),
  consumerType: z.enum(CONSUMER_TYPES, { error: 'Select a valid consumer type' }).default('Residential'),
  monthlyUnits: num(0, 100000),
  monthlyBill: num(0, 10000000),
  roofArea: num(0, 1000000).default(0),
  shadowPct: num(0, 50).default(0),
});
type CalcInput = z.output<typeof calcSchema>;

@Controller()
export class CalculatorController {
  private readonly logger = new Logger('Calculator');

  constructor(private readonly db: DatabaseService) {}

  // POST /api/recommend → { calc }. Pure maths, answered at once; the report is saved in the background.
  @Post('recommend')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: TEN_MINUTES } })
  recommend(@Body(new ZodValidationPipe(calcSchema)) input: CalcInput) {
    const calc = calculateSolar(input);
    if (this.db.configured) {
      this.db
        .query('insert into calculator_reports (input, result) values ($1, $2)', [JSON.stringify(input), JSON.stringify(calc)])
        .catch((e: Error) => this.logger.error(`report save failed: ${e.message}`));
    }
    return { calc };
  }
}

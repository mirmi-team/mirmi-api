import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsISO8601, Matches } from 'class-validator';

export class AdminScheduleQueryDto {
  @ApiProperty({ example: '2026-08-31', description: 'YYYY-MM-DD' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'date는 YYYY-MM-DD 형식이어야 합니다.',
  })
  @IsISO8601({ strict: true }, { message: '유효한 날짜가 아닙니다.' })
  date: string;

  @ApiProperty({ example: 5, description: '층 (정수)' })
  @Type(() => Number)
  @IsInt({ message: 'floor는 정수여야 합니다.' })
  floor: number;
}

import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsString,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class RoomDto {
  @IsString() @Length(1, 40) name: string;
  @IsInt() @Min(1) @Max(1000) capacity: number;
}

const parseJson = (value: unknown) => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
};

/** Multipart body: `rooms` arrives as a JSON string next to the uploaded file. */
export class SeatingPlanDto {
  @Transform(({ value }) => {
    const parsed = parseJson(value);
    return Array.isArray(parsed) ? plainToInstance(RoomDto, parsed) : parsed;
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => RoomDto)
  rooms: RoomDto[];
}

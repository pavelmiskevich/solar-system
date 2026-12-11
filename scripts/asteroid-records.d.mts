// Нужен tests/asteroids.test.ts: это JS-модуль, node исполняет его как есть,
// а tsc в него не заглядывает — верит соседнему объявлению.

export const A_MAX: number;

export interface AsteroidBody {
  name: string;
  a: number;
  e: number;
  i: number;
  om: number;
  w: number;
  ma: number;
  H: number;
  epoch: number;
}

export function parsePopulation(
  payload: { fields: string[]; data: unknown[][] },
  title: string,
): AsteroidBody[];

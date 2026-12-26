// Типы для tests/asteroidCatalog.test.ts: сам скрипт на JS, чтобы node запускал его
// без сборки, а tsc без объявления не пустит его в строгий тест.

export const REQUIRED_COLUMNS: readonly string[];
export const A_MAX: number;
export const MAX_ECCENTRICITY_BYTE: number;

export function eccentricityToByte(e: number): number;

export interface Body {
  name: string;
  /** большая полуось, а.е. */
  a: number;
  /** эксцентриситет */
  e: number;
  /** наклонение к эклиптике, градусы */
  i: number;
  /** долгота восходящего узла, градусы */
  om: number;
  /** аргумент перицентра, градусы */
  w: number;
  /** средняя аномалия на эпоху, градусы */
  ma: number;
  /** абсолютная звёздная величина */
  H: number;
  /** юлианский день */
  epoch: number;
}

export interface Dropped {
  /** строк, у которых обязательного элемента нет совсем */
  incomplete: number;
  /** строк, у которых элемент есть, но он не годится */
  invalid: number;
  total: number;
  /** первые отброшенные записи - по ним видно, что именно пришло */
  samples: string[];
}

export function parseBodies(
  fields: readonly string[] | undefined,
  records: readonly (readonly unknown[])[] | null | undefined,
): { bodies: Body[]; dropped: Dropped };

export function toCommonEpoch(bodies: Body[]): { epoch: number; shifted: number; bodies: Body[] };

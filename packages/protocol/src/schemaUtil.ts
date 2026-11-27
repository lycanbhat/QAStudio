import { Type, type TLiteral, type TSchema, type TUnion } from '@sinclair/typebox';

/** String enum. Emitted as `anyOf` of consts; the emitter collapses it to `enum`. */
export function StringEnum<const T extends readonly [string, ...string[]]>(
  values: T,
  options: { $id?: string; description?: string } = {},
): TUnion<TLiteral<T[number]>[]> {
  return Type.Union(
    values.map((v) => Type.Literal(v)),
    options,
  ) as TUnion<TLiteral<T[number]>[]>;
}

type ObjOptions = { $id?: string; description?: string };
/** Closed object (no unknown properties). */
export const Obj = <P extends Record<string, TSchema>>(
  props: P,
  options: ObjOptions | string = {},
) =>
  Type.Object(props, {
    additionalProperties: false,
    ...(typeof options === 'string' ? { description: options } : options),
  });

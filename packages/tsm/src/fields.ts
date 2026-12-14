import type { JsonRecord, JsonValue } from "./json.js";
import { err, ok, type Result } from "tsnc/result";

export type WrongShape = { readonly kind: "wrong-shape" };

export type Codec<T, E> = {
  readonly decode: (value: JsonValue) => Result<T, E>;
  readonly encode: (value: T) => JsonValue;
};

export type Schema<Known, E> = {
  readonly [K in keyof Known & string]: Codec<Known[K], E>;
};

export type KnownEntryOf<Known, K extends keyof Known & string> = {
  readonly kind: "known";
  readonly name: K;
  readonly value: Known[K];
};

export type KnownEntry<Known> = {
  readonly [K in keyof Known & string]: KnownEntryOf<Known, K>;
}[keyof Known & string];

export type HeldEntry<Held extends string> = { readonly kind: "held"; readonly name: Held };

export type ExtraEntry = { readonly kind: "extra"; readonly key: string; readonly value: JsonValue };

export type Entry<Known, Held extends string> = KnownEntry<Known> | HeldEntry<Held> | ExtraEntry;

export type FieldError<Known, E> = {
  readonly kind: "field";
  readonly field: keyof Known & string;
  readonly error: E;
};

export type MissingHeld<Held extends string> = { readonly kind: "missing-held"; readonly name: Held };

export const guarded = <V extends JsonValue>(accepts: (value: JsonValue) => value is V): Codec<V, WrongShape> => ({
  decode: (value) => (accepts(value) ? ok(value) : err({ kind: "wrong-shape" })),
  encode: (value) => value,
});

const encodeKnown = <Known, E, K extends keyof Known & string>(
  schema: Schema<Known, E>,
  entry: KnownEntryOf<Known, K>,
): JsonValue => schema[entry.name].encode(entry.value);

const decodeKnown = <Known, E, K extends keyof Known & string>(
  schema: Schema<Known, E>,
  name: K,
  json: JsonValue,
): Result<KnownEntryOf<Known, K>, FieldError<Known, E>> => {
  const decoded = schema[name].decode(json);
  return decoded.kind === "ok"
    ? ok({ kind: "known", name, value: decoded.value })
    : err({ kind: "field", field: name, error: decoded.error });
};

export class Fields<Known, Held extends string = never> {
  readonly #entries: readonly Entry<Known, Held>[];

  declare private readonly invariantInHeld: (held: Held) => Held;

  private constructor(entries: readonly Entry<Known, Held>[]) {
    this.#entries = entries;
  }

  static empty<Known>(): Fields<Known> {
    return new Fields<Known>([]);
  }

  static decode<Known, E>(
    schema: Schema<Known, E>,
    record: JsonRecord,
  ): Result<Fields<Known>, FieldError<Known, E>> {
    const entries = Fields.entries<Known, E, never>(schema, [], record);
    return entries.kind === "ok" ? ok(new Fields(entries.value)) : entries;
  }

  static decodeHeld<Known, E, Held extends string>(
    schema: Schema<Known, E>,
    held: readonly Held[],
    record: JsonRecord,
  ): Result<Fields<Known, Held>, FieldError<Known, E> | MissingHeld<Held>> {
    const missing = held.find((name) => !Object.hasOwn(record, name));
    if (missing !== undefined) return err({ kind: "missing-held", name: missing });
    const entries = Fields.entries(schema, held, record);
    return entries.kind === "ok" ? ok(new Fields(entries.value)) : entries;
  }

  private static entries<Known, E, Held extends string>(
    schema: Schema<Known, E>,
    held: readonly Held[],
    record: JsonRecord,
  ): Result<readonly Entry<Known, Held>[], FieldError<Known, E>> {
    const isHeld = (key: string): key is Held => held.some((name) => name === key);
    const isKnown = (key: string): key is keyof Known & string => Object.hasOwn(schema, key);
    const entries: Entry<Known, Held>[] = [];
    for (const [key, value] of Object.entries(record)) {
      if (isHeld(key)) {
        entries.push({ kind: "held", name: key });
      } else if (isKnown(key)) {
        const entry = decodeKnown(schema, key, value);
        if (entry.kind === "err") return entry;
        entries.push(entry.value);
      } else {
        entries.push({ kind: "extra", key, value });
      }
    }
    return ok(entries);
  }

  get<K extends keyof Known & string>(name: K): Known[K] | undefined {
    const entry = this.#entries.find(
      (candidate): candidate is KnownEntryOf<Known, K> => candidate.kind === "known" && candidate.name === name,
    );
    return entry?.value;
  }

  extra(key: string): JsonValue | undefined {
    const entry = this.#entries.find(
      (candidate): candidate is ExtraEntry => candidate.kind === "extra" && candidate.key === key,
    );
    return entry?.value;
  }

  with<K extends keyof Known & string>(name: K, value: Known[K]): Fields<Known, Held> {
    const replacement: KnownEntryOf<Known, K> = { kind: "known", name, value };
    const present = this.#entries.some((entry) => entry.kind === "known" && entry.name === name);
    return new Fields(
      present
        ? this.#entries.map((entry) => (entry.kind === "known" && entry.name === name ? replacement : entry))
        : [...this.#entries, replacement],
    );
  }

  encode<E>(schema: Schema<Known, E>, held: { readonly [H in Held]: JsonValue }): JsonRecord {
    return Object.fromEntries(
      this.#entries.map((entry) => {
        switch (entry.kind) {
          case "known":
            return [entry.name, encodeKnown(schema, entry)] as const;
          case "held":
            return [entry.name, held[entry.name]] as const;
          case "extra":
            return [entry.key, entry.value] as const;
        }
      }),
    );
  }
}

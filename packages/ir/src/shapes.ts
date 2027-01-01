// Names the scalar and array inputs that stand for the fields of an object, for lowering and the engine alike.
import {
  arrayOf,
  identities,
  isArray,
  isNullable,
  presenceOf,
  type ArraySort,
  type Fn,
  type Param,
  type Presence,
  type Shape,
  type Sort,
  type When,
} from './ir.js';

/** Whether a shape is that of an array with a fixed length. */
export const isPair = (sort: Sort | Shape): sort is Shape => typeof sort !== 'string' && sort[0]?.name === '0';

/** Whether a shape is that of an array with one of several fixed lengths. The first field is the length, as the tag. */
export const isPairs = (sort: Sort | Shape): boolean =>
  typeof sort !== 'string' && sort[0]?.name === 'length' && !!sort[0].tag && sort[1]?.name === '0';

/** Whether a shape is that of an array with a fixed length, or has one at any depth. */
export const holdsPair = (sort: Sort | Shape): boolean =>
  typeof sort !== 'string' && (sort[0]?.name === '0' || isPairs(sort) || sort.some((field) => holdsPair(field.sort)));

/** The inputs for the fields of an object. `outer` says when there is an object. */
export function inputsOf(prefix: string, shape: Shape, outer?: When): Param[] {
  const at = (when: When): When => ({ ...when, tag: prefix + '.' + when.tag });
  return shape.flatMap(({ name, sort, refinement, nil, when: own, cases, array, collection }): Param[] => {
    if (array)
      return arrayInputs(prefix + '.' + name, {
        sort,
        collection,
        ...(refinement && { refinement }),
        ...(nil && { nil }),
      }).map((input) => ({
        ...(outer && isNullable(outer.sort) && { when: outer }),
        ...input,
      }));
    const when = own ? at(own) : outer;
    return typeof sort === 'string'
      ? [
          {
            name: prefix + '.' + name,
            sort,
            ...(refinement && { refinement }),
            ...(when && { when }),
            ...(cases && { cases: cases.map((one) => ({ ...one, when: at(one.when) })) }),
          },
        ]
      : objectLeaves(name ? prefix + '.' + name : prefix, { sort, ...(nil && { nil }) }, when);
  });
}

/** The inputs of an object in which no field is an array. Each is a scalar. */
export const leaves = inputsOf as (...of: Parameters<typeof inputsOf>) => (Param & { sort: Sort })[];

/** The arrays that an array consists of: itself, or those of `fieldArrays` for an array of objects. */
export const arraysOf = (name: string, sort: Sort | Shape): { name: string; sort: ArraySort; refinement?: string }[] =>
  typeof sort === 'string'
    ? [{ name, sort: arrayOf(sort as Exclude<Sort, 'object' | 'unknown'>) }]
    : fieldArrays(name, sort);

/**
 * The inputs for an array with this name, where a numeric type is that of the elements. If it can be missing, the first
 * one says whether it is there.
 */
export const arrayInputs = (
  name: string,
  { sort, refinement, nil, collection }: Pick<Shape[number], 'sort' | 'refinement' | 'nil' | 'collection'>,
): Param[] => [
  ...(nil ? [{ name: presenceOf(name), sort: nil, object: true as const }] : []),
  ...arraysOf(name, sort).map(({ refinement: own = refinement, ...array }) => ({
    ...(nil && { when: whenThere(presenceOf(name), nil) }),
    ...array,
    ...(collection === 'Set' && { set: true as const }),
    ...(own && { refinement: own + '[]' }),
  })),
];

/**
 * The inputs for an object with this name. If it can be missing, the first one says whether it is there. If it can be a
 * scalar instead, the first one is the whole value, and `kinds` are the types that it can have.
 */
export const objectLeaves = (
  name: string,
  { sort, nil, kinds }: { sort: Shape; nil?: Presence; kinds?: string },
  outer?: When,
): ReturnType<typeof leaves> =>
  nil === 'unknown'
    ? [{ name, sort: nil, ...(kinds && { refinement: kinds }) }, ...leaves(name, sort, whenObject(name, nil, kinds))]
    : nil
      ? [{ name, sort: nil, object: true, ...(outer && { when: outer }) }, ...leaves(name, sort, whenThere(name, nil))]
      : leaves(name, sort, outer);

/** The condition for the fields of an object that can be missing. */
export const whenObject = (name: string, nil: Presence, kinds?: string): When =>
  nil === 'unknown'
    ? { tag: name, sort: nil, values: kinds === 'Function|NonCallableObject' ? 'NonCallableObject' : 'object' }
    : whenThere(name, nil);

/** The same for the elements of an array that can be missing. */
export const whenThere = (name: string, nil: Presence): When => ({
  tag: name,
  sort: nil,
  values: nil === 'unknown' ? 'Array' : '',
});

/**
 * The arrays of an array of records: one for each leaf field, and one with a number for each object, which says where
 * two elements are the same object. Nothing is known about the numbers of the objects in a parameter.
 */
export const fieldArrays = (name: string, shape: Shape): { name: string; sort: ArraySort; refinement?: string }[] => [
  ...leaves(name + '[]', shape).map((field) => ({
    ...field,
    sort: arrayOf(field.sort as Exclude<Sort, 'object' | 'unknown'>),
  })),
  { name: identities(name), sort: 'bigint[]' },
];

/** The arrays that a result consists of, with what follows the name of the result in the name of each. */
export const resultArrays = ({ arrayResult, recordResult, object }: Fn): { name: string; sort: ArraySort }[] =>
  recordResult
    ? fieldArrays('', recordResult.sort)
    : arrayResult
      ? [{ name: '', sort: arrayResult }]
      : object
        ? inputsOf('', object.sort).flatMap(({ name, sort }) => (isArray(sort) ? [{ name, sort }] : []))
        : [];

/** Whether the result is one object that holds an array. */
export const holdsArray = (fn: Fn) => !!fn.object && resultArrays(fn).length > 0;

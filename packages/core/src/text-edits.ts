/** A rewrite and the position in the input for each UTF-16 offset in the output. */
export interface MappedText {
  text: string;
  origin: (offset: number) => number;
}

export interface TextEdit {
  start: number;
  end: number;
  text: string;
  /** Inserted text normally points to start. A moved fragment can supply its own map. */
  origin?: (delta: number) => number;
}

export function compose(first: MappedText, second: MappedText): MappedText {
  return { text: second.text, origin: (offset) => first.origin(second.origin(offset)) };
}

/** Assemble copied ranges, generated fragments and nested rewrites in output order. */
export class TextBuilder<T = never> {
  private text = '';
  private readonly pieces: { start: number; from: number | MappedText['origin']; data?: T }[] = [];

  append(text: string, from: number | MappedText['origin'], data?: T) {
    this.pieces.push({ start: this.text.length, from, data });
    this.text += text;
  }

  copy(text: string, start: number, data?: T) {
    this.append(text, (delta) => start + delta, data);
  }

  finish() {
    const { pieces, text } = this;
    function piece(offset: number) {
      let low = 0,
        high = pieces.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (pieces[mid]!.start <= offset) low = mid + 1;
        else high = mid;
      }
      return pieces[low - 1];
    }
    return {
      text,
      data: (offset: number) => piece(offset)?.data,
      origin: (offset: number) => {
        const part = piece(offset);
        if (!part) return offset;
        return typeof part.from === 'number' ? part.from : part.from(offset - part.start);
      },
    };
  }
}

/** Keep insertion order at a shared offset. The last edit also labels the unchanged range after it. */
export function applyEdits<T extends TextEdit>(input: string, edits: readonly T[]) {
  const result = new TextBuilder<T>();
  let cursor = 0,
    previous: T | undefined;
  for (const edit of edits.toSorted((a, b) => a.start - b.start)) {
    result.copy(input.slice(cursor, edit.start), cursor, previous);
    result.append(edit.text, edit.origin ?? edit.start, edit);
    cursor = edit.end;
    previous = edit;
  }
  result.copy(input.slice(cursor), cursor, previous);
  return result.finish();
}

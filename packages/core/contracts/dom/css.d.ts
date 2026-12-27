interface CSSStyleDeclaration {
  readonly length: uint32;
  readonly cssText: string;
  /** @requires true */
  getPropertyValue(property: string): string;
  /** @ensures result === '' || result === 'important' */
  getPropertyPriority(property: string): string;
}

interface CSSRuleList {
  readonly length: uint32;
}

interface StyleSheetList {
  readonly length: uint32;
}

interface MediaList {
  readonly length: uint32;
}

interface CSSUnitValue {
  readonly value: FiniteNumber;
  readonly unit: string;
}

// maxLength and minLength are -1 when the attribute is missing. valueAsNumber is NaN when the value is
// not a number.
interface HTMLInputElement {
  readonly valueAsNumber: float64;
  /** @range -1 Int32.MAX_VALUE */
  readonly maxLength: int;
  /** @range -1 Int32.MAX_VALUE */
  readonly minLength: int;
  /** @range 1 Int32.MAX_VALUE */
  readonly size: uint32;
  readonly childElementCount: uint32;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientTop: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetTop: int;
  readonly defaultChecked: boolean;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly formNoValidate: boolean;
  readonly indeterminate: boolean;
  readonly multiple: boolean;
  readonly readOnly: boolean;
  readonly required: boolean;
  readonly willValidate: boolean;
  readonly webkitdirectory: boolean;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;
  readonly accept: string;
  readonly alt: string;
  readonly autocomplete: string;
  readonly dirName: string;
  readonly formAction: string;
  readonly formEnctype: string;
  readonly formMethod: string;
  readonly formTarget: string;
  readonly max: string;
  readonly min: string;
  readonly name: string;
  readonly pattern: string;
  readonly placeholder: string;
  readonly src: string;
  readonly step: string;
  readonly type: string;
  readonly defaultValue: string;
  readonly value: string;
  readonly validationMessage: string;
  readonly popoverTargetAction: string;
  readonly title: string;
  readonly lang: string;
  readonly dir: string;
  readonly accessKey: string;
  readonly innerText: string;
  readonly contentEditable: string;
  readonly localName: string;
  readonly tagName: string;
  readonly id: string;
  readonly className: string;
  readonly slot: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly validity: ValidityState;
  readonly style: CSSStyleDeclaration;
  readonly classList: DOMTokenList;
  readonly attributes: NamedNodeMap;
  readonly part: DOMTokenList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly form: HTMLElement | null;
  readonly files: FileList | null;
  readonly list: HTMLElement | null;
  readonly labels: NodeList | null;
  readonly selectionStart: uint32 | null;
  readonly selectionEnd: uint32 | null;
  readonly selectionDirection: string | null;
  readonly popoverTargetElement: Element | null;
  readonly popover: string | null;
  readonly offsetParent: Element | null;
  readonly namespaceURI: string | null;
  readonly prefix: string | null;
  readonly shadowRoot: ShadowRoot | null;
  readonly firstElementChild: Element | null;
  readonly lastElementChild: Element | null;
  readonly previousElementSibling: Element | null;
  readonly nextElementSibling: Element | null;
  readonly assignedSlot: HTMLElement | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;
  /** @range 1 11 */
  readonly nodeType: uint32;
  readonly parentNode: Node | null;
  readonly firstChild: Node | null;
  readonly lastChild: Node | null;
  readonly previousSibling: Node | null;
  readonly nextSibling: Node | null;
  hasPointerCapture(pointerId: int): boolean;
  /** @requires true */
  hasAttribute(qualifiedName: string): boolean;
  /** @requires true */
  hasAttributes(): boolean;
}

interface HTMLTextAreaElement {
  /** @range 1 Int32.MAX_VALUE */
  readonly cols: uint32;
  /** @range 1 Int32.MAX_VALUE */
  readonly rows: uint32;
  /** @range -1 Int32.MAX_VALUE */
  readonly maxLength: int;
  /** @range -1 Int32.MAX_VALUE */
  readonly minLength: int;
  readonly textLength: uint32;
  readonly selectionStart: uint32;
  readonly selectionEnd: uint32;
  readonly childElementCount: uint32;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientTop: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetTop: int;
  readonly disabled: boolean;
  readonly readOnly: boolean;
  readonly required: boolean;
  readonly willValidate: boolean;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;
  readonly autocomplete: string;
  readonly dirName: string;
  readonly name: string;
  readonly placeholder: string;
  readonly wrap: string;
  readonly type: string;
  readonly defaultValue: string;
  readonly value: string;
  readonly validationMessage: string;
  readonly selectionDirection: string;
  readonly title: string;
  readonly lang: string;
  readonly dir: string;
  readonly accessKey: string;
  readonly innerText: string;
  readonly contentEditable: string;
  readonly localName: string;
  readonly tagName: string;
  readonly id: string;
  readonly className: string;
  readonly slot: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly validity: ValidityState;
  readonly labels: NodeList;
  readonly style: CSSStyleDeclaration;
  readonly classList: DOMTokenList;
  readonly attributes: NamedNodeMap;
  readonly part: DOMTokenList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly form: HTMLElement | null;
  readonly popover: string | null;
  readonly offsetParent: Element | null;
  readonly namespaceURI: string | null;
  readonly prefix: string | null;
  readonly shadowRoot: ShadowRoot | null;
  readonly firstElementChild: Element | null;
  readonly lastElementChild: Element | null;
  readonly previousElementSibling: Element | null;
  readonly nextElementSibling: Element | null;
  readonly assignedSlot: HTMLElement | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;
  /** @range 1 11 */
  readonly nodeType: uint32;
  readonly parentNode: Node | null;
  readonly firstChild: Node | null;
  readonly lastChild: Node | null;
  readonly previousSibling: Node | null;
  readonly nextSibling: Node | null;
  hasPointerCapture(pointerId: int): boolean;
  /** @requires true */
  hasAttribute(qualifiedName: string): boolean;
  /** @requires true */
  hasAttributes(): boolean;
}

// selectedIndex is -1 when no option is selected.
interface HTMLSelectElement {
  readonly length: uint32;
  /** @range -1 Int32.MAX_VALUE */
  readonly selectedIndex: int;
  readonly size: uint32;
  readonly childElementCount: uint32;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientTop: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetTop: int;
  readonly disabled: boolean;
  readonly multiple: boolean;
  readonly required: boolean;
  readonly willValidate: boolean;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;
  readonly autocomplete: string;
  readonly name: string;
  readonly type: string;
  readonly value: string;
  readonly validationMessage: string;
  readonly title: string;
  readonly lang: string;
  readonly dir: string;
  readonly accessKey: string;
  readonly innerText: string;
  readonly contentEditable: string;
  readonly localName: string;
  readonly tagName: string;
  readonly id: string;
  readonly className: string;
  readonly slot: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly options: HTMLOptionsCollection;
  readonly selectedOptions: HTMLCollection;
  readonly validity: ValidityState;
  readonly labels: NodeList;
  readonly style: CSSStyleDeclaration;
  readonly classList: DOMTokenList;
  readonly attributes: NamedNodeMap;
  readonly part: DOMTokenList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly form: HTMLElement | null;
  readonly popover: string | null;
  readonly offsetParent: Element | null;
  readonly namespaceURI: string | null;
  readonly prefix: string | null;
  readonly shadowRoot: ShadowRoot | null;
  readonly firstElementChild: Element | null;
  readonly lastElementChild: Element | null;
  readonly previousElementSibling: Element | null;
  readonly nextElementSibling: Element | null;
  readonly assignedSlot: HTMLElement | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;
  /** @range 1 11 */
  readonly nodeType: uint32;
  readonly parentNode: Node | null;
  readonly firstChild: Node | null;
  readonly lastChild: Node | null;
  readonly previousSibling: Node | null;
  readonly nextSibling: Node | null;
  hasPointerCapture(pointerId: int): boolean;
  /** @requires true */
  hasAttribute(qualifiedName: string): boolean;
  /** @requires true */
  hasAttributes(): boolean;
}

interface HTMLOptionElement {
  /** @range 0 Int32.MAX_VALUE */
  readonly index: uint32;
  readonly childElementCount: uint32;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientTop: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetTop: int;
  readonly disabled: boolean;
  readonly defaultSelected: boolean;
  readonly selected: boolean;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;
  readonly label: string;
  readonly value: string;
  readonly text: string;
  readonly title: string;
  readonly lang: string;
  readonly dir: string;
  readonly accessKey: string;
  readonly innerText: string;
  readonly contentEditable: string;
  readonly localName: string;
  readonly tagName: string;
  readonly id: string;
  readonly className: string;
  readonly slot: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly style: CSSStyleDeclaration;
  readonly classList: DOMTokenList;
  readonly attributes: NamedNodeMap;
  readonly part: DOMTokenList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly form: HTMLElement | null;
  readonly popover: string | null;
  readonly offsetParent: Element | null;
  readonly namespaceURI: string | null;
  readonly prefix: string | null;
  readonly shadowRoot: ShadowRoot | null;
  readonly firstElementChild: Element | null;
  readonly lastElementChild: Element | null;
  readonly previousElementSibling: Element | null;
  readonly nextElementSibling: Element | null;
  readonly assignedSlot: HTMLElement | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;
  /** @range 1 11 */
  readonly nodeType: uint32;
  readonly parentNode: Node | null;
  readonly firstChild: Node | null;
  readonly lastChild: Node | null;
  readonly previousSibling: Node | null;
  readonly nextSibling: Node | null;
  hasPointerCapture(pointerId: int): boolean;
  /** @requires true */
  hasAttribute(qualifiedName: string): boolean;
  /** @requires true */
  hasAttributes(): boolean;
}

interface HTMLProgressElement {
  readonly value: FiniteNumber;
  readonly max: FiniteNumber;
  readonly position: FiniteNumber;
  readonly childElementCount: uint32;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientTop: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetTop: int;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;
  readonly title: string;
  readonly lang: string;
  readonly dir: string;
  readonly accessKey: string;
  readonly innerText: string;
  readonly contentEditable: string;
  readonly localName: string;
  readonly tagName: string;
  readonly id: string;
  readonly className: string;
  readonly slot: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly labels: NodeList;
  readonly style: CSSStyleDeclaration;
  readonly classList: DOMTokenList;
  readonly attributes: NamedNodeMap;
  readonly part: DOMTokenList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly popover: string | null;
  readonly offsetParent: Element | null;
  readonly namespaceURI: string | null;
  readonly prefix: string | null;
  readonly shadowRoot: ShadowRoot | null;
  readonly firstElementChild: Element | null;
  readonly lastElementChild: Element | null;
  readonly previousElementSibling: Element | null;
  readonly nextElementSibling: Element | null;
  readonly assignedSlot: HTMLElement | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;
  /** @range 1 11 */
  readonly nodeType: uint32;
  readonly parentNode: Node | null;
  readonly firstChild: Node | null;
  readonly lastChild: Node | null;
  readonly previousSibling: Node | null;
  readonly nextSibling: Node | null;
  hasPointerCapture(pointerId: int): boolean;
  /** @requires true */
  hasAttribute(qualifiedName: string): boolean;
  /** @requires true */
  hasAttributes(): boolean;
}

interface HTMLMeterElement {
  readonly value: FiniteNumber;
  readonly min: FiniteNumber;
  readonly max: FiniteNumber;
  readonly low: FiniteNumber;
  readonly high: FiniteNumber;
  readonly optimum: FiniteNumber;
  readonly childElementCount: uint32;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientTop: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetTop: int;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;
  readonly title: string;
  readonly lang: string;
  readonly dir: string;
  readonly accessKey: string;
  readonly innerText: string;
  readonly contentEditable: string;
  readonly localName: string;
  readonly tagName: string;
  readonly id: string;
  readonly className: string;
  readonly slot: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly labels: NodeList;
  readonly style: CSSStyleDeclaration;
  readonly classList: DOMTokenList;
  readonly attributes: NamedNodeMap;
  readonly part: DOMTokenList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly popover: string | null;
  readonly offsetParent: Element | null;
  readonly namespaceURI: string | null;
  readonly prefix: string | null;
  readonly shadowRoot: ShadowRoot | null;
  readonly firstElementChild: Element | null;
  readonly lastElementChild: Element | null;
  readonly previousElementSibling: Element | null;
  readonly nextElementSibling: Element | null;
  readonly assignedSlot: HTMLElement | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;
  /** @range 1 11 */
  readonly nodeType: uint32;
  readonly parentNode: Node | null;
  readonly firstChild: Node | null;
  readonly lastChild: Node | null;
  readonly previousSibling: Node | null;
  readonly nextSibling: Node | null;
  hasPointerCapture(pointerId: int): boolean;
  /** @requires true */
  hasAttribute(qualifiedName: string): boolean;
  /** @requires true */
  hasAttributes(): boolean;
}

interface HTMLOptionsCollection {
  readonly length: uint32;
  /** @range -1 Int32.MAX_VALUE */
  readonly selectedIndex: int;
}

interface HTMLFormControlsCollection {
  readonly length: uint32;
}

interface RadioNodeList {
  readonly length: uint32;
  readonly value: string;
}

// The constraint validation state of a form control.
interface ValidityState {
  readonly valueMissing: boolean;
  readonly typeMismatch: boolean;
  readonly patternMismatch: boolean;
  readonly tooLong: boolean;
  readonly tooShort: boolean;
  readonly rangeUnderflow: boolean;
  readonly rangeOverflow: boolean;
  readonly stepMismatch: boolean;
  readonly badInput: boolean;
  readonly customError: boolean;
  readonly valid: boolean;
}

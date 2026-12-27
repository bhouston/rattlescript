// currentTime, outputLatency, AudioParam.value and DynamicsCompressorNode.reduction are left out. The
// rendering thread can change them between two reads in the same task.
interface BaseAudioContext {
  readonly sampleRate: FiniteNumber;
  readonly state: string;
  readonly destination: AudioDestinationNode;
}

interface AudioContext {
  readonly sampleRate: FiniteNumber;
  readonly baseLatency: FiniteNumber;
  readonly state: string;
  readonly destination: AudioDestinationNode;
}

interface OfflineAudioContext {
  readonly sampleRate: FiniteNumber;
  readonly state: string;
  readonly destination: AudioDestinationNode;
  readonly length: uint32 | null;
}

interface AudioBuffer {
  readonly sampleRate: FiniteNumber;
  readonly duration: FiniteNumber;
  readonly length: uint32;
  readonly numberOfChannels: uint32;
}

interface AudioNode {
  readonly channelCount: uint32;
  readonly numberOfInputs: uint32;
  readonly numberOfOutputs: uint32;
  readonly channelCountMode: string;
  readonly channelInterpretation: string;
  readonly context: BaseAudioContext;
  /** @requires true */
  disconnect(): void;
}

interface AudioDestinationNode {
  readonly maxChannelCount: uint32;
  readonly channelCount: uint32;
  readonly numberOfInputs: uint32;
  readonly numberOfOutputs: uint32;
  readonly channelCountMode: string;
  readonly channelInterpretation: string;
  readonly context: BaseAudioContext;
  /** @requires true */
  disconnect(): void;
}

interface AudioParam {
  readonly defaultValue: FiniteNumber;
  readonly minValue: FiniteNumber;
  readonly maxValue: FiniteNumber;
}

interface AnalyserNode {
  /** @range 32 32768 */
  readonly fftSize: uint32;
  /** @range 16 16384 */
  readonly frequencyBinCount: uint32;
  readonly smoothingTimeConstant: NormalizedFloat;
  readonly minDecibels: FiniteNumber;
  readonly maxDecibels: FiniteNumber;
  readonly channelCount: uint32;
  readonly numberOfInputs: uint32;
  readonly numberOfOutputs: uint32;
  readonly channelCountMode: string;
  readonly channelInterpretation: string;
  readonly context: BaseAudioContext;
  /** @requires true */
  disconnect(): void;
}

interface PannerNode {
  readonly coneOuterGain: NormalizedFloat;
  readonly coneInnerAngle: FiniteNumber;
  readonly coneOuterAngle: FiniteNumber;
  readonly maxDistance: FiniteNumber;
  readonly refDistance: FiniteNumber;
  readonly rolloffFactor: FiniteNumber;
  readonly channelCount: uint32;
  readonly numberOfInputs: uint32;
  readonly numberOfOutputs: uint32;
  readonly panningModel: string;
  readonly distanceModel: string;
  readonly channelCountMode: string;
  readonly channelInterpretation: string;
  readonly positionX: AudioParam;
  readonly positionY: AudioParam;
  readonly positionZ: AudioParam;
  readonly orientationX: AudioParam;
  readonly orientationY: AudioParam;
  readonly orientationZ: AudioParam;
  readonly context: BaseAudioContext;
  /** @requires true */
  disconnect(): void;
}

interface AudioBufferSourceNode {
  readonly loopStart: FiniteNumber;
  readonly loopEnd: FiniteNumber;
  readonly channelCount: uint32;
  readonly numberOfInputs: uint32;
  readonly numberOfOutputs: uint32;
  readonly loop: boolean;
  readonly channelCountMode: string;
  readonly channelInterpretation: string;
  readonly playbackRate: AudioParam;
  readonly detune: AudioParam;
  readonly context: BaseAudioContext;
  readonly buffer: AudioBuffer | null;
  /** @requires true */
  disconnect(): void;
}

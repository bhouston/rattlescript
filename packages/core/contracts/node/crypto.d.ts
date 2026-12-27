interface NodeCrypto {
  /**
   * @requires min < max
   * @requires max - min < 281474976710656
   * @ensures min <= result && result < max
   */
  randomInt(min: int, max: int): int;
}

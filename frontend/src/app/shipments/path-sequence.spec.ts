import { abbreviate } from './path-sequence';

describe('abbreviate', () => {
  it('uses the initials of a province with several words', () => {
    expect(abbreviate('Hai Phong')).toBe('HP');
    expect(abbreviate('Bac Ninh')).toBe('BN');
    expect(abbreviate('Thai Nguyen')).toBe('TN');
  });

  it('uses a short name where initials would be unreadable', () => {
    expect(abbreviate('Hanoi')).toBe('HN');
    expect(abbreviate('Ho Chi Minh City')).toBe('HCM');
  });

  it('keeps the first three letters of a single word, and shows ? when unknown', () => {
    expect(abbreviate('Hue')).toBe('HUE');
    expect(abbreviate('Danang')).toBe('DAN');
    expect(abbreviate(undefined)).toBe('?');
  });
});

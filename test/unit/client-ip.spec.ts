import { ipKey, sameSecret } from '../../src/common/client-ip';
import { canonicalEmail } from '../../src/common/fields';

test('limits count an IPv6 line (a /64) as one visitor, and IPv4 by address', () => {
  expect(ipKey('203.0.113.7')).toBe('203.0.113.7');
  expect(ipKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
  expect(ipKey('2001:db8:1:2:aaaa::1')).toBe(ipKey('2001:0DB8:0001:0002:bbbb:cccc:dddd:eeee'));
  expect(ipKey('2001:db8:1:2::1')).not.toBe(ipKey('2001:db8:1:3::1'));
  expect(ipKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
  expect(ipKey('::1')).toBe('0:0:0:0::/64');
  expect(ipKey(undefined)).toBe('unknown');
});

test('secrets of any length are compared', () => {
  expect(sameSecret('abc', 'abc')).toBe(true);
  expect(sameSecret('abc', 'abcd')).toBe(false);
  expect(sameSecret('', 'abc')).toBe(false);
});

test('one mailbox, one spelling', () => {
  expect(canonicalEmail('Some.One+shop@googlemail.com')).toBe('someone@gmail.com');
  expect(canonicalEmail('some.one+shop@example.com')).toBe('some.one@example.com');
  expect(canonicalEmail('+tag@example.com')).toBe('+tag@example.com');
});

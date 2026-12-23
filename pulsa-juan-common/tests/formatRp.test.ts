import { readRupiahCell } from '../src/formatRp';

describe('readRupiahCell', () => {
  it.each([
    ['12500', 12500], ['0', 0], ['25', 25],
    ['12.500', 12500], ['12,500', 12500], ['1.250.000', 1250000], ['1,250,000', 1250000],
    ['Rp 12.500', 12500], ['Rp12.500,-', 12500], ['IDR 12,500', 12500], ['12 500', 12500],
    ['12.500,00', 12500], ['12,500.00', 12500], ['12500.00', 12500], ['12345.67', 12346],
  ])('reads %s as %d', (cell, rupiah) => expect(readRupiahCell(cell)).toBe(rupiah));

  it.each(['12.5', '6,2', '0.500', '1.2345', '12.500.00', '1.250,000.5', '-500', 'gratis', ''])('refuses the unclear amount "%s"', (cell) => expect(readRupiahCell(cell)).toBeNull());
});

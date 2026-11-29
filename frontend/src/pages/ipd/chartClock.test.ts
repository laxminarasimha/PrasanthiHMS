import { describe, expect, it } from 'vitest'
import { addDays, ago, at, clockOffset, inputValue, roundClock, serverMs, serverStamp, shortDate, slotWord, stamp, whenAt, whenSlot } from './chartClock'

describe('the server’s times, read by hand', () => {
  it('reads "YYYY-MM-DD HH:mm" the same on every phone, and back again', () => {
    expect(serverStamp(serverMs('2026-11-29 22:00'))).toBe('2026-11-29 22:00')
    expect(serverMs('2026-11-29 22:00') - serverMs('2026-11-29 21:00')).toBe(3600000)
    expect(serverMs('2026-11-29T06:05:30') - serverMs('2026-11-29 06:05')).toBe(30000)
    expect(serverMs('2026-11-30') - serverMs('2026-11-29 00:00')).toBe(86400000)
    expect(Number.isNaN(serverMs('soon'))).toBe(true)
    expect(Number.isNaN(serverMs(null))).toBe(true)
  })

  it('works out the server’s clock against the device’s, and nothing from a time it cannot read', () => {
    const offset = clockOffset('2026-11-29 10:00', 5000)
    expect(serverStamp(5000 + offset)).toBe('2026-11-29 10:00')
    expect(clockOffset('', 5000)).toBe(0)
  })

  it('counts days across the end of a month', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01')
    expect(addDays('2026-12-01', -1)).toBe('2026-11-30')
    expect(shortDate('2026-12-03')).toBe('3 Dec')
  })
})

describe('chart times in words', () => {
  it('says a column’s time the way the ward says it', () => {
    expect(roundClock('08:00')).toBe('8 AM')
    expect(roundClock('14:30')).toBe('2:30 PM')
    expect(roundClock('00:00')).toBe('12 midnight')
    expect(roundClock('12:00')).toBe('12 noon')
    expect(roundClock('22:00')).toBe('10 PM')
    expect(slotWord('06:00')).toBe('6 AM')
    expect(slotWord('STAT')).toBe('STAT')
    expect(slotWord('PRN')).toBe('as needed')
  })

  it('names the day only when it is not the one shown', () => {
    expect(whenAt('2026-11-29 09:45', '2026-11-29')).toBe('9:45 AM')
    expect(whenAt('2026-11-28 23:30', '2026-11-29')).toBe('yesterday 11:30 PM')
    expect(whenAt('2026-11-26 09:45', '2026-11-29')).toBe('26 Nov 9:45 AM')
    expect(whenSlot('2026-11-29 11:00', '2026-11-29')).toBe('11 AM')
    expect(whenSlot('2026-11-28 23:00', '2026-11-29')).toBe('yesterday 11 PM')
    expect(whenSlot('2026-11-30 06:00', '2026-11-29')).toBe('6 AM tomorrow')
  })

  it('says how long ago, and today or the date', () => {
    expect(ago(12)).toBe('12 min ago')
    expect(ago(70)).toBe('1 h 10 min ago')
    expect(ago(1500)).toBe('1 d 1 h ago')
    expect(at('2026-11-29 14:05', '2026-11-29')).toBe('Today 2:05 PM')
    expect(at('2026-11-28 14:05', '2026-11-29')).toMatch(/^28 Nov 2026 2:05 PM$/)
  })

  it('moves between a date-time box and the server’s way of writing a time', () => {
    expect(stamp('2026-11-29T10:05')).toBe('2026-11-29 10:05')
    expect(inputValue('2026-11-29 10:05')).toBe('2026-11-29T10:05')
  })
})

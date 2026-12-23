import { fitFlipAges, januarySchedule } from './januarySchedule'
export const FIT_AND_FLIP_AGE_GROUPS = januarySchedule
  ? 'Twisters for ages 7–9, Tornadoes for ages 10–12, and Cyclones for ages 13–15'
  : 'Tornadoes for ages 8–11 and Cyclones for ages 12–15'

export const FIT_AND_FLIP_PUBLIC_COPY = {
  serviceType: 'Youth fitness and sports performance training',
  description: `Fit & Flip offers coached youth fitness, strength training, and tumbling in Bowie, MD. Compare prices, weekly times, and trial classes for ages ${fitFlipAges}.`,
  heading: 'Youth athletic training in Bowie, MD',
  intro: `Fit & Flip is a coached fitness class for ages ${fitFlipAges}. Athletes build strength, power, and body control through resistance work and gymnastics-inspired movement. Kids new to organized sports can start here, too.`,
} as const

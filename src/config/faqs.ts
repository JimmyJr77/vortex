import { fitFlipAges } from './januarySchedule'
export interface Faq {
  question: string
  answer: string
}

/** Shared visible homepage content and FAQPage structured data. */
export const HOME_FAQS: Faq[] = [
  {
    question: "What is the difference between Gymnastics and Fit & Flip?",
    answer: `Gymnastics is the pathway for learning and progressing in gymnastics skills, including floor tumbling. Fit & Flip is our athletic development program for ages ${fitFlipAges}: strength, explosiveness, and gymnastics-inspired tumbling and body control. Choose by your athlete’s age, experience, and goal.`,
  },
  {
    question: "Does my child have to compete to train seriously?",
    answer: "No. Our developmental and team gymnastics pathways share a commitment to meaningful, high-quality development. Only team athletes compete. Developmental athletes still work toward real skill progression, strength, and confidence.",
  },
  {
    question: "Is Fit & Flip only for gymnasts?",
    answer: `No. Fit & Flip serves athletes ages ${fitFlipAges} from cheer, acro, dance, gymnastics, and field, court, and other sports. Body control connects the strength and explosiveness work, helping athletes become more capable movers overall.`,
  },
  {
    question: "Can an athlete do both programs?",
    answer: `Yes. Gymnasts ages ${fitFlipAges} who want an additional emphasis on strength and explosiveness can use Fit & Flip to complement their gymnastics training. Talk with our team about an appropriate starting point and schedule.`,
  },
  {
    question: "Where should a beginner start?",
    answer: `To learn gymnastics and floor-tumbling skills, start with Gymnastics. Ages 2–5 have caregiver or preschool classes. For ages 6–17, new gymnasts can look for Tornadoes; those with prior gymnastics or tumbling experience start with a Trial Assessment. Fit & Flip welcomes ages ${fitFlipAges} for athletic development, strength, and body control, including athletes who tumble for another sport.`,
  },
]

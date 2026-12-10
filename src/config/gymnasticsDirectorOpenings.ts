export const DIRECTOR_OPENINGS = [
  {
    value: 'developing',
    title: 'Gymnastics Program Director / Head Coach — Growth Opportunity',
    shortTitle: 'Developing Program Director / Head Coach',
    salary: '$50,000–$65,000',
    salaryBasis: 'relevant experience and readiness for the role',
    heading: 'Grow from a strong athlete or coach into a program leader',
    description: [
      'We’re looking for an energetic, positive coach who is great with kids and ready to take the next step in gymnastics leadership.',
      'Working closely with the owner, you’ll help develop athletes, lead our gymnastics team, build curriculum, and support other coaches. You’ll receive guidance as you develop the organizational, communication, and leadership skills needed to run a successful program.',
      'Former collegiate gymnasts and coaches stepping into program leadership for the first time are encouraged to apply. Previous experience directing a program is not required. Strong gymnastics knowledge, sound judgment, and the ability to teach and mentor children are essential.',
    ],
    responsibilitiesHeading: 'What you’ll do',
    responsibilities: [
      'Lead team practices and help athletes develop strong fundamentals, confidence, and consistent training habits.',
      'Co-develop curriculum, lesson plans, and skill progressions with the owner.',
      'Coach classes, evaluate athletes, track progress, and recommend placements.',
      'Communicate with parents about goals, progress, and questions.',
      'Help mentor coaches through demonstrations, feedback, and shared planning.',
      'Support team scheduling, meet preparation, and program growth.',
      'Take on increasing leadership responsibility as your experience develops.',
    ],
    qualifications: [
      'A strong gymnastics background and the ability to explain skills clearly.',
      'Experience teaching, coaching, or mentoring children.',
      'Positive energy, patience, dependability, and attention to detail.',
      'Knowledge of appropriate progressions, spotting, and equipment use.',
      'Initiative, openness to feedback, and a desire to grow as a coach and leader.',
    ],
    growth: 'This role offers professional development, increasing responsibility, and opportunities for salary growth as your contributions and the program grow.',
    applicationDetails: 'Include your gymnastics background, experience working with children, leadership goals, and earliest available start date.',
  },
  {
    value: 'experienced',
    title: 'Experienced Gymnastics Program Director / Head Coach',
    shortTitle: 'Experienced Program Director / Head Coach',
    salary: '$60,000–$75,000',
    salaryBasis: 'relevant coaching and program leadership experience',
    heading: 'Help build and lead a growing gymnastics program',
    description: [
      'We’re seeking an experienced, positive gymnastics leader who can take responsibility for daily program delivery while working alongside the owner to shape its direction and growth.',
      'You’ll run our gymnastics team, develop curriculum, evaluate athletes, mentor coaches, and establish clear standards for instruction and athlete development. You should be comfortable making sound coaching decisions, communicating with families, and helping staff deliver consistent, high-quality classes.',
    ],
    responsibilitiesHeading: 'What you’ll own',
    responsibilities: [
      'Team leadership: plan practices, set athlete goals, guide placements, and coordinate meet preparation and participation.',
      'Curriculum: create and maintain lesson plans, skill progressions, evaluation standards, and recreational-to-team pathways.',
      'Coaching quality: lead instruction and establish positive, age-appropriate expectations for technique, attention, and training habits.',
      'Athlete development: evaluate readiness, monitor progress, and communicate clear development goals.',
      'Coach development: train, mentor, and provide constructive feedback to staff.',
      'Parent communication: explain progress, address concerns, and build trusting relationships with families.',
      'Program operations: partner with the owner on schedules, staffing needs, equipment priorities, and growth.',
    ],
    qualifications: [
      'Demonstrated success leading a gymnastics team, coaching staff, or program.',
      'Strong technical knowledge and experience coaching children and developmental team athletes.',
      'Experience creating curriculum and evaluating athlete progress.',
      'Confident spotting, sound judgment, and appropriate equipment use.',
      'Strong organization, parent communication, and staff mentoring skills.',
      'A positive, high-energy coaching style and a collaborative approach to leadership.',
    ],
    growth: 'This role offers meaningful influence over program development, expanded leadership responsibility, and opportunities for salary growth as the program grows.',
    applicationDetails: 'Include your coaching background, teams or programs you’ve led, examples of athlete and staff development, and earliest available start date.',
  },
] as const

export type DirectorOpening = typeof DIRECTOR_OPENINGS[number]['value']

export const DIRECTOR_PROGRAM_DESCRIPTION = 'Our boys’ and girls’ beginner and developmental programs serve children ages 2 through approximately 14. We emphasize tumbling, strength, and foundational skills across artistic gymnastics, acrobatics, and trampoline and tumbling, using trampoline, bars, beam, vault, pommel, and rings.'
export const DIRECTOR_SCHEDULE = 'Monday–Friday, 2–9 p.m.; Saturday, 8 a.m.–noon—39 scheduled hours per week. Additional time may be needed for planning, meetings, and team events; total workload expectations will be discussed during hiring. As the program and coaching staff grow, there will be opportunities for greater schedule flexibility as coverage allows.'
export const DIRECTOR_BENEFITS = 'Earned sick and safe leave is provided as required by Maryland law. No additional benefits or bonuses are offered.'

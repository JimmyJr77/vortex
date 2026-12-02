import { BUSINESS_FACILITY_PHOTO } from './contact'
import publicArticles from './publicArticles.json'

export const RETURNING_TO_GYMNASTICS_GUIDE = {
  ...publicArticles.returningToGymnastics,
  breadcrumbLabel: 'Returning to Gymnastics as an Adult',
  title: 'Returning to Gymnastics as an Adult | Vortex Athletics',
  heading: 'Returning to gymnastics as an adult',
  description:
    'Return to adult gymnastics at Vortex in Bowie, MD. Explore coached Typhoons classes for ages 18 and up, choose a starting skill, and book a drop-in.',
  image: BUSINESS_FACILITY_PHOTO.src,
  cardImage: '/gym-DSC02636-768.webp',
  imageAlt: BUSINESS_FACILITY_PHOTO.alt,
} as const

import { fitFlipAges } from './januarySchedule'
import publicArticles from './publicArticles.json'
import searchPhotos from './publicSearchPhotos.json'

export const BOWIE_YOUTH_SPORTS_GUIDE = {
  ...publicArticles.bowieYouthSports,
  breadcrumbLabel: 'Bowie Youth Sports Guide',
  title: 'Youth Sports & Athletics in Bowie, MD | Vortex',
  heading: 'A parent’s guide to youth sports in Bowie, MD',
  description:
    `Explore youth sports in Bowie, MD, with Vortex gymnastics for ages 2–17 and Fit & Flip for ages ${fitFlipAges}. Find class times, prices, and a first trial.`,
  image: searchPhotos.fitAndFlip,
  imageSrcSet: searchPhotos.fitAndFlipSrcSet,
  cardImage: searchPhotos.fitAndFlip,
  cardImageSrcSet: searchPhotos.fitAndFlipSrcSet,
  imageAlt: 'A young Vortex athlete practicing a flip on a trampoline in Bowie, Maryland',
} as const

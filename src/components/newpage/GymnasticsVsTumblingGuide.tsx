import { fitFlipAges } from '../../config/januarySchedule'
import { useEffect } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { BOWIE_YOUTH_SPORTS_GUIDE } from '../../config/bowieYouthSportsGuide'
import { FIT_AND_FLIP_AGE_GROUPS } from '../../config/fitAndFlipCopy'
import { contactInquiryHref, CONTACT_INQUIRY_PATH } from '../../config/contact'
import { GYMNASTICS_VS_TUMBLING_GUIDE } from '../../config/gymnasticsVsTumblingGuide'
import { PRESCHOOL_GYMNASTICS_GUIDE } from '../../config/preschoolGymnasticsGuide'
import trainingVideo from '../../config/publicTrainingVideo.json'
import { RETURNING_TO_GYMNASTICS_GUIDE } from '../../config/returningToGymnasticsGuide'
import GuideBreadcrumb from './GuideBreadcrumb'
import GuideByline from './GuideByline'
import './AthleticDevelopmentGuide.css'

const HERO_IMAGE_SIZES = '(max-width: 760px) 91vw, (max-width: 1264px) 43vw, 520px'

export default function GymnasticsVsTumblingGuide() {
  const guide = GYMNASTICS_VS_TUMBLING_GUIDE
  const { hash } = useLocation()

  useEffect(() => {
    if (!hash) return
    const frame = requestAnimationFrame(() => {
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start', behavior: 'instant' })
    })
    return () => cancelAnimationFrame(frame)
  }, [hash])

  return (
    <article className="athletic-guide" aria-labelledby="gymnastics-tumbling-title">
      <header className="athletic-guide-hero">
        <div className="athletic-guide-shell athletic-guide-intro">
          <div>
            <GuideBreadcrumb guideLabel={guide.breadcrumbLabel} />
            <h1 id="gymnastics-tumbling-title">{guide.heading}</h1>
            <p className="athletic-guide-lead">
              Tumbling is a group of acrobatic skills children practice on a floor or track.
              A gymnastics class can teach tumbling alongside other skills, such as balancing or working
              on apparatus. See which classes include{' '}
              <Link to="/gymnastics#trampoline-tumbling">tumbling and trampoline training at Vortex</Link>, or explore{' '}
              <a href="#nearby-tumbling-classes">tumbling class options at Vortex</a>.
            </p>
            <GuideByline datePublished={guide.datePublished} dateModified={guide.dateModified} />
            <div className="athletic-guide-actions">
              <Link className="np-button" to="/gymnastics#open-free-trial" data-analytics-cta="guide_start_training" data-analytics-section="gymnastics_vs_tumbling_guide">
                Find a Vortex gymnastics trial <ArrowUpRight size={17} aria-hidden="true" />
              </Link>
              <Link className="athletic-guide-trial" to={contactInquiryHref('trampoline-tumbling')} data-analytics-cta="guide_explore_program" data-analytics-section="gymnastics_vs_tumbling_guide">
                Ask about tumbling placement
              </Link>
            </div>
          </div>
          <picture>
            <source type="image/avif" srcSet={guide.imageAvifSrcSet} sizes={HERO_IMAGE_SIZES} />
            <img className="athletic-guide-image" src={guide.image} alt={guide.imageAlt}
              srcSet={guide.imageSrcSet} sizes={HERO_IMAGE_SIZES}
              width={1600} height={1067} fetchPriority="high" />
          </picture>
        </div>
      </header>

      <div className="athletic-guide-body">
        <nav className="athletic-guide-index" aria-label="In this guide">
          <ul>
            <li><a href="#where-tumbling-fits">Where tumbling fits</a></li>
            <li><a href="#choose-a-class">Which class to try</a></li>
            <li><a href="#handspring-class-placement">Choosing a back handspring class</a></li>
            <li><a href="#teen-gymnastics-options">Starting gymnastics or tumbling as a teen</a></li>
            <li><a href="#boys-gymnastics">Boys’ gymnastics and apparatus classes</a></li>
            <li><a href="#nearby-tumbling-classes">Tumbling class options at Vortex</a></li>
            <li><a href="#nearby-trampoline-gymnastics">Coached trampoline gymnastics near Bowie</a></li>
            <li><a href="#accessible-gymnastics">Adaptive and accessible gymnastics</a></li>
            <li><a href="#questions-for-the-coach">Questions for the coach</a></li>
          </ul>
        </nav>

        <section id="where-tumbling-fits">
          <h2>Where tumbling fits in gymnastics</h2>
          <p>
            A roll, cartwheel, or round-off can be part of a tumbling progression. A coach might first
            watch how a child supports their weight or finishes a movement before asking them to
            connect it to the next skill.
          </p>
          <p>
            In artistic gymnastics, tumbling is part of the floor routine. In competitive Trampoline &amp; Tumbling,
            athletes perform power tumbling on a sprung runway. USA Gymnastics also lists individual trampoline,
            synchronized trampoline, and double mini as events in that discipline. If you’re looking for a
            dedicated tumbling class, ask how much time the coach spends on floor or track skills.
          </p>
          <p>
            <Link to={`${trainingVideo.path}#gymnastics-skills`}>Watch tumbling on the track and floor at Vortex</Link>.
          </p>
          <p>
            <a href="https://members.usagym.org/pages/gymnastics101/women/events.html">Artistic gymnastics events</a>
            {' · '}
            <a href="https://members.usagym.org/pages/gymnastics101/tt/events.html">Trampoline &amp; Tumbling events</a>
            {' '}from USA Gymnastics.
          </p>
        </section>

        <section id="choose-a-class">
          <h2>Which class should your child try in Bowie?</h2>
          <ul>
            <li>
              <strong>To learn gymnastics skills, including floor tumbling.</strong> Start with{' '}
              <Link to="/gymnastics#beginner">Vortex’s developmental gymnastics classes</Link>. First-time
              gymnasts ages 6–17 can look for a Tornadoes trial to work on rolls, cartwheels, and handstands.
              Children can also work on more advanced skills without entering meets. If your child has trained before,{' '}
              <Link to="/gymnastics#class-placement">compare recreational gymnastics levels and placement</Link>.
            </li>
            <li>
              <strong>To build strength and power for tumbling, cheer, or another sport.</strong> Explore{' '}
              <Link to="/fit-and-flip#body-control">Fit &amp; Flip</Link>. Coaches combine resistance work
              and jump training with drills on trampolines and tumble tracks. We offer trials in
              {' '}{FIT_AND_FLIP_AGE_GROUPS}.
            </li>
            <li>
              <strong>To focus on a particular floor or track skill.</strong> Tell Vortex what your child can do
              independently and what they want to learn. <a href="#nearby-tumbling-classes">Choose a tumbling pathway at Vortex</a>.
            </li>
          </ul>
          <p className="mt-4">
            A 10-year-old who wants to learn a cartwheel can start with Tornadoes. A 10-year-old cheer athlete
            working on a stronger takeoff and steadier landing could start with Fit &amp; Flip. If your child has
            a specific skill in mind, tell the coach what they can already do and ask which class works on it.
          </p>
          <h3 id="handspring-class-placement" className="athletic-guide-subheading scroll-mt-24">
            First back handspring or connecting skills?
          </h3>
          <p>
            Learning a first back handspring and connecting a handspring to other skills need different starting
            points. Tell the Vortex coach which skills your child can repeat independently, which need help,
            and whether they have practiced on the floor or a tumble track. We can check placement before you book.
          </p>
          <p>
            For a developmental gymnastics class at Vortex, tell the coach which skills your child can do independently.
            A front or back handspring is one of several skills coaches check for Vortex A4 Elite placement.{' '}
            <Link to="/gymnastics#class-placement">See how Vortex places experienced gymnasts</Link>.
          </p>
          <p>
            <Link to={`${BOWIE_YOUTH_SPORTS_GUIDE.path}#youth-gymnastics-classes`}>Compare youth gymnastics classes near Bowie</Link>{' '}
            by age and how coaches place new students. For a cheer team,{' '}
            <Link to={`${BOWIE_YOUTH_SPORTS_GUIDE.path}#youth-cheerleading`}>compare sideline and all-star cheer in Bowie</Link>.
          </p>
          <p>For ages 2–5, see <Link to={PRESCHOOL_GYMNASTICS_GUIDE.path}>what kids practice in preschool gymnastics</Link>.</p>
        </section>

        <section id="teen-gymnastics-options">
          <h2>Gymnastics and tumbling classes for teens near Bowie</h2>
          <p>
            At Vortex, teens can start with foundations or return to skills they learned when they were younger.
            First-time gymnasts ages 13–17 can look for a{' '}
            <Link to="/gymnastics#first-visit">Tornadoes trial at Vortex</Link>.
            Teens who have taken gymnastics before can look for a{' '}
            <Link to="/gymnastics#experienced-trial">Trial Assessment</Link> for placement.
          </p>
          <p>
            For strength, jumping, and body-control work, Fit &amp; Flip enrolls through age 15. At age 18,
            beginners and returning gymnasts can join Vortex’s{' '}
            <Link to="/adult-gymnastics#adult-availability">coached Typhoons class</Link>.
          </p>
        </section>

        <section id="boys-gymnastics">
          <h2>Boys’ gymnastics and apparatus classes near Bowie</h2>
          <p>
            If your child wants to work on rings, pommel horse, or high bar, ask which apparatus their group
            uses. Those are events in men’s artistic gymnastics, along with floor, vault, and parallel bars.{' '}
            <a href="https://members.usagym.org/pages/gymnastics101/men/events.html">See the men’s artistic events from USA Gymnastics</a>.
          </p>
          <p>
            Vortex’s beginner Tornadoes classes teach rolls, cartwheels, handstands, and controlled landings.
            First-time gymnasts ages 6–17 can look for a trial.{' '}
            <Link to="/gymnastics#first-visit">See how a Vortex trial works</Link>.
            For a particular apparatus goal, <Link to={CONTACT_INQUIRY_PATH}>ask Vortex about apparatus and class placement</Link>{' '}
            so we can confirm the equipment and instruction available for your child’s group.
          </p>
        </section>

        <section id="nearby-tumbling-classes">
          <h2>Tumbling class options at Vortex in Bowie</h2>
          <p>
            A dedicated tumbling class concentrates on floor or track skills. A broader gymnastics class
            includes tumbling alongside other movement and apparatus work. If you’re comparing a dedicated
            provider such as Train For Greatness with Vortex, check that the class format matches your goal.
          </p>
          <ul>
            <li><strong>Learn gymnastics foundations.</strong> Vortex’s developmental classes include floor tumbling.{' '}
              <Link to="/gymnastics#beginner">See beginner skills and classes</Link> or{' '}
              <Link to="/gymnastics#open-free-trial">find a Tornadoes trial</Link> for ages 6–17.</li>
            <li><strong>Build strength and body control.</strong> Fit &amp; Flip combines strength work, jumps, and
              gymnastics-inspired movement for ages {fitFlipAges}.{' '}
              <Link to="/fit-and-flip#body-control">See how Vortex trains body control</Link>.</li>
            <li><strong>Work toward a specific skill.</strong> Share your child’s age, experience, and goal.{' '}
              <Link to={contactInquiryHref('trampoline-tumbling')}>Ask Vortex about tumbling placement</Link>{' '}
              before choosing a class.</li>
          </ul>
          <p className="mt-4">
            Looking for yourself?{' '}
            <Link to={`${RETURNING_TO_GYMNASTICS_GUIDE.path}#nearby-adult-gymnastics`}>See how to start adult gymnastics at Vortex</Link>.
          </p>
        </section>

        <section id="nearby-trampoline-gymnastics">
          <h2>Coached trampoline gymnastics near Bowie</h2>
          <p>
            In a coached class, children practice skills such as jumping in place and landing with control.
            A trampoline park visit has a different format, so check what instruction a class includes.
          </p>
          <p>
            At Vortex, Fit &amp; Flip uses trampolines and tumble tracks as part of strength and body-control
            training for ages {fitFlipAges}.{' '}
            <Link to="/fit-and-flip#body-control">See how Fit &amp; Flip uses trampolines</Link>.
          </p>
          <p>
            For a class or evaluation focused on Trampoline &amp; Tumbling, tell us your child’s age, experience,
            and the equipment they want to use so we can check available options.{' '}
            <Link to={contactInquiryHref('trampoline-tumbling')}>Ask Vortex about trampoline gymnastics</Link>.
          </p>
        </section>

        <section id="accessible-gymnastics">
          <h2>Adaptive and accessible gymnastics near Bowie</h2>
          <p>
            Before booking, tell Vortex what would help your child participate. Ask about the space, noise
            levels, equipment, and what children are expected to do independently. We can discuss your child’s
            needs and confirm whether a current class is a suitable fit.{' '}
            <Link to={CONTACT_INQUIRY_PATH}>Ask Vortex about class access or participation</Link>.
          </p>
          <p>
            Share any previous gymnastics experience and the support that has worked in other group activities.
            Confirm arrangements with us before registering for a trial.
          </p>
        </section>

        <section id="questions-for-the-coach">
          <h2>Three questions to ask before booking</h2>
          <ul>
            <li>Which skills do beginners practice, and are there prerequisites for this class?</li>
            <li>How much time will my child spend on floor or track work compared with other activities?</li>
            <li>What will you look for before moving my child on to their next skill?</li>
          </ul>
        </section>

        <aside className="athletic-guide-next" aria-labelledby="gymnastics-tumbling-next">
          <h2 id="gymnastics-tumbling-next">Try youth gymnastics at Vortex in Bowie</h2>
          <p>
            New gymnasts ages 6–17 can look for a Tornadoes trial to practice floor tumbling foundations.
            If your child already has gymnastics or tumbling experience, a Trial Assessment helps our coaches choose a starting level.
          </p>
          <div className="athletic-guide-actions">
            <Link className="np-button" to="/gymnastics#open-free-trial" data-analytics-cta="free_trial_section" data-analytics-section="gymnastics_vs_tumbling_guide">
              Find a beginner gymnastics trial <ArrowUpRight size={17} aria-hidden="true" />
            </Link>
            <Link className="athletic-guide-trial" to="/gymnastics#open-free-trial-class-placement" data-analytics-cta="free_trial_section" data-analytics-section="gymnastics_vs_tumbling_guide">
              Find a Trial Assessment
            </Link>
            <Link className="athletic-guide-trial" to="/gymnastics#youth-gymnastics-schedule">See weekly gymnastics class times</Link>
          </div>
        </aside>
      </div>
    </article>
  )
}

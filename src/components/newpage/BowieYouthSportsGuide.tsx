import { fitFlipAges } from '../../config/januarySchedule'
import { useEffect } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { ATHLETIC_DEVELOPMENT_GUIDE } from '../../config/athleticDevelopmentGuide'
import { FIT_AND_FLIP_AGE_GROUPS } from '../../config/fitAndFlipCopy'
import { BOWIE_YOUTH_SPORTS_GUIDE } from '../../config/bowieYouthSportsGuide'
import { BUSINESS_NAP, CONTACT_INQUIRY_PATH } from '../../config/contact'
import { GYMNASTICS_VS_TUMBLING_GUIDE } from '../../config/gymnasticsVsTumblingGuide'
import { PRESCHOOL_GYMNASTICS_GUIDE } from '../../config/preschoolGymnasticsGuide'
import { DEVELOPMENTAL_GYMNASTICS_DROP_IN_HREF, FIT_AND_FLIP_DROP_IN_HREF } from '../../utils/publicBookingPrograms'
import GuideBreadcrumb from './GuideBreadcrumb'
import GuideByline from './GuideByline'
import './AthleticDevelopmentGuide.css'

export default function BowieYouthSportsGuide() {
  const { hash } = useLocation()

  useEffect(() => {
    if (!hash) return
    const frame = requestAnimationFrame(() => {
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start', behavior: 'instant' })
    })
    return () => cancelAnimationFrame(frame)
  }, [hash])

  return (
    <article className="athletic-guide" aria-labelledby="bowie-youth-sports-title">
      <header className="athletic-guide-hero">
        <div className="athletic-guide-shell athletic-guide-intro">
          <div>
            <GuideBreadcrumb guideLabel={BOWIE_YOUTH_SPORTS_GUIDE.breadcrumbLabel} />
            <h1 id="bowie-youth-sports-title">{BOWIE_YOUTH_SPORTS_GUIDE.heading}</h1>
            <p className="athletic-guide-lead">
              Looking for youth sports in Bowie? At Vortex Athletics &amp; Gymnastics, children can start
              gymnastics at age 2 or build strength, jumping skills, and body control in Fit &amp; Flip
              from ages {fitFlipAges}. Use this guide to choose a Vortex class that fits your child and their sports schedule.
            </p>
            <GuideByline datePublished={BOWIE_YOUTH_SPORTS_GUIDE.datePublished} dateModified={BOWIE_YOUTH_SPORTS_GUIDE.dateModified} />
            <div className="athletic-guide-actions">
              <Link className="np-button" to="/gymnastics#first-visit" data-analytics-cta="guide_start_training" data-analytics-section="bowie_youth_sports_guide">
                Find a Vortex gymnastics trial <ArrowUpRight size={17} aria-hidden="true" />
              </Link>
              <Link className="athletic-guide-trial" to="/fit-and-flip#training-fit" data-analytics-cta="guide_explore_program" data-analytics-section="bowie_youth_sports_guide">
                Explore Vortex Fit &amp; Flip
              </Link>
            </div>
          </div>
          <img className="athletic-guide-image" src={BOWIE_YOUTH_SPORTS_GUIDE.image}
            srcSet={BOWIE_YOUTH_SPORTS_GUIDE.imageSrcSet}
            sizes="(max-width: 760px) 91vw, (max-width: 1264px) 43vw, 520px"
            alt={BOWIE_YOUTH_SPORTS_GUIDE.imageAlt} width={900} height={675} fetchPriority="high" />
        </div>
      </header>

      <div className="athletic-guide-body">
        <nav className="athletic-guide-index" aria-label="In this guide">
          <ul>
            <li><a href="#youth-gymnastics-classes">Start with Vortex gymnastics</a></li>
            <li><a href="#local-programs">Local sports context</a></li>
            <li><a href="#youth-cheerleading">Youth cheerleading in Bowie</a></li>
            <li><a href="#indoor-winter-sports">Indoor winter sports</a></li>
            <li><a href="#choose-an-activity">How to choose an activity</a></li>
            <li><a href="#first-sports-ages-2-5">First sports classes for ages 2–5</a></li>
            <li><a href="#compare-athletic-training">Compare coached fitness and athletic training</a></li>
            <li><a href="#high-school-sports-training">High school sports training</a></li>
            <li><a href="#youth-team-training">Youth team training</a></li>
            <li><a href="#fitness-without-a-team">Fitness without joining a team</a></li>
            <li><a href="#parkour-and-ninja">Parkour, ninja classes, and obstacle courses</a></li>
            <li><a href="#teen-fitness-rooms">Fitness rooms for teens</a></li>
            <li><a href="#homeschool-pe">Homeschool gymnastics and PE</a></li>
            <li><a href="#before-signup">What to check before registering</a></li>
            <li><a href="#lower-cost-youth-sports">Lower-cost youth sports and fitness</a></li>
          </ul>
        </nav>

        <section id="youth-gymnastics-classes">
          <h2>Youth gymnastics classes at Vortex in Bowie</h2>
          <p>
            Start with your child’s age and experience. At {BUSINESS_NAP.name}, a first visit helps your
            family see the coaching, try the activities, and choose a starting group.
          </p>
          <ul>
            <li><strong>Ages 2–3: Dirt Devils.</strong> A caregiver joins the child for balance, rolling, and jumping through play.</li>
            <li><strong>Ages 4–5: Twisters.</strong> Children practice introductory shapes and landings in a coach-led group.</li>
            <li><strong>Ages 6–17: developmental gymnastics.</strong> First-time gymnasts can look for a Tornadoes trial. Athletes with experience can look for a Trial Assessment for placement.</li>
          </ul>
          <p className="mt-4">
            <Link to="/gymnastics">Compare Vortex gymnastics classes by age and level</Link> ·{' '}
            <Link to="/gymnastics#youth-gymnastics-schedule">See weekly Vortex gymnastics times</Link> ·{' '}
            <Link to="/gymnastics#first-visit">See what to expect at a first Vortex class</Link> ·{' '}
            <Link to="/gymnastics#trampoline-tumbling">See how Vortex teaches floor tumbling in group classes</Link>
          </p>
        </section>

        <section id="local-programs">
          <h2>Where to look for youth sports and athletics in Bowie</h2>
          <p>
            A sport-specific team teaches the game; Vortex gives children coached time to build gymnastics
            skills, strength, and body control. The local league and public recreation resources below can
            help you plan the rest of the week around a <Link to="/fit-and-flip#fit-flip-schedule">Vortex class</Link>.
            Confirm ages and registration details with the organization running each activity.
          </p>
          <ul>
            <li>
              <strong>Bowie Boys &amp; Girls Club.</strong> The club’s track and field program serves ages 5–18,
              with indoor and outdoor seasons. Check the practice location before registering.{' '}
              <a href="https://www.bbgc.com/programs/track-and-field">View track and field</a> ·{' '}
              <a href="https://www.bbgc.com/programs">View all club programs</a>
            </li>
            <li>
              <strong>Bowie recreational baseball.</strong> Bowie Boys &amp; Girls Club offers recreational baseball
              for ages 4–14, with games and practices in Bowie. Start with T-ball in 4U or 5U and coach pitch in
              6U through 8U. Use the club’s birthdate chart to find your child’s division.{' '}
              <a href="https://www.bbgc.com/programs/baseball">Compare Bowie baseball divisions</a>
            </li>
            <li>
              <strong>Bowie FC soccer.</strong> The club’s Developmental program is part of Bowie Boys &amp; Girls Club
              and welcomes U4–U10 players without tryouts. Its competitive Academy has County and Travel teams
              for U8–U18, with tryouts. Ask the club which age group fits your child’s birth date.{' '}
              <a href="https://bowiesoccer.com/programs/">Compare Bowie FC soccer programs</a>
            </li>
            <li>
              <strong>BallerTykes basketball.</strong> The Bowie program serves ages 2–8. Its Rookies group
              introduces ages 2–3 to handling the ball through games. Use the registration page to confirm your
              child’s age group and current Bowie sessions.{' '}
              <a href="https://www.ballertykes.com/rookies">See what Rookies practice</a> ·{' '}
              <a href="https://www.ballertykes.com/register">Check BallerTykes sessions in Bowie</a>
            </li>
            <li>
              <strong>South Bowie Boys &amp; Girls Club.</strong> For 2026–27, Sharks basketball serves ages 5–14.
              The coed Sharks Squirts group introduces ages 5–8 to basketball with three players per side and
              eight-foot baskets.{' '}
              <a href="https://southbowiesharks.org/winter-sports-are-open/sbbgcc-basketball/">Check South Bowie basketball</a> ·{' '}
              <a href="https://southbowiesharks.org/open-sports/">Check South Bowie Sharks registrations</a>
            </li>
            <li>
              <strong>City of Bowie Municipal Gymnasium.</strong> Check for basketball, volleyball, and other court
              activities. Membership is limited to residents within Bowie’s city limits. Guests need to come with a
              member. Check youth supervision rules before visiting.{' '}
              <a href="https://www.cityofbowie.org/104/Gymnasium">Check city gym membership and rules</a>
            </li>
            <li>
              <strong>Bowie Ice Arena.</strong> A public skate gives beginners a chance to try the ice before committing
              to group lessons. Check the public session schedule and skate rental details, or look for a Learn-to-Skate
              group that fits your child.{' '}
              <a href="https://www.cityofbowie.org/650/Public-Skating-Sessions">Check public skating</a> ·{' '}
              <a href="https://www.cityofbowie.org/485/Lessons-Camps">View skating lessons</a> ·{' '}
              <a href="#youth-ice-hockey">Compare youth ice hockey programs</a>
            </li>
            <li>
              <strong>Learn to swim in Bowie and nearby.</strong> NotYetPro offers private, semi-private, and trio
              swim lessons in Bowie. Prince George’s County offers youth lessons for ages 6–12, teen
              lessons for ages 13–17, and adapted lessons for county residents with disabilities ages 4 and up.
              Check your child’s age group and the pool location before registering.{' '}
              <a href="https://www.notyetpro.org/swimschool/book/">Check NotYetPro lessons in Bowie</a> ·{' '}
              <a href="https://www.pgparks.com/things-to-do/aquatics">Check county swim lessons</a>
            </li>
            <li>
              <strong>Prince George’s County Parks and Recreation.</strong> Compare leagues, skills classes, and camps
              across sports such as soccer and tennis. In PARKS DIRECT, choose Activity Search and filter by
              age and location. Try Bowie Community Center or South Bowie Community Center for nearby options.{' '}
              <a href="https://www.pgparks.com/things-to-do/sports">Explore county youth sports</a> ·{' '}
              <a href="https://help.pgparksdirect.com/a/1416705-how-to-register-for-an-activity">Find and register for a county activity</a>
            </li>
          </ul>
        </section>

        <section id="youth-cheerleading">
          <h2>Youth cheerleading in Bowie</h2>
          <p>
            Start with where your child wants to perform. Sideline cheer takes place at games. All-star programs
            can teach routine skills in a beginner group or prepare a team for competition.
          </p>
          <ul>
            <li>
              <strong>Sideline cheer.</strong> South Bowie Boys &amp; Girls Club lists sideline cheer for ages 5–14
              during football season. Athletes learn motions, jumps, and cheers. Check the next season’s age
              cutoff and registration.{' '}
              <a href="https://southbowiesharks.org/lady-sharks-cheer-program/sbbgc-sideline-cheer/">See the Lady Sharks sideline cheer program</a>.
            </li>
            <li>
              <strong>Tumbling or strength practice.</strong>{' '}
              <Link to="/gymnastics#trampoline-tumbling">Find coached floor tumbling in Vortex’s group gymnastics classes</Link>.
              For a class focused on floor or track skills,{' '}
              <Link to={`${GYMNASTICS_VS_TUMBLING_GUIDE.path}#nearby-tumbling-classes`}>choose a Vortex tumbling pathway</Link>{' '}
              and check what your child needs to know before starting. Fit &amp; Flip offers athletes ages {fitFlipAges} coached
              strength, jumping, and body control practice alongside their sport.{' '}
              <Link to="/fit-and-flip#body-control">See what Fit &amp; Flip athletes practice</Link>.
            </li>
          </ul>
        </section>

        <section id="indoor-winter-sports">
          <h2>Indoor winter sports for kids near Bowie</h2>
          <ul>
            <li>
              <strong>Soccer skills and small-sided games.</strong> DMV Marksmen’s indoor junior academy serves ages
              4–10 at Holy Trinity’s Reiber Center in Glenn Dale. Bowie FC’s winter futsal is part of its Academy
              County and Travel team programs.{' '}
              <a href="https://www.marksmenelite.com/marksmen-jr-academy--ages-6-10">Check indoor soccer training</a> ·{' '}
              <a href="https://bowiesoccer.com/programs/">See the Bowie FC futsal pathway</a>
            </li>
            <li>
              <strong>Winter basketball league.</strong> South Bowie Sharks teams practice and play league games.
              Check registration and ask where your child’s team will play.{' '}
              <a href="https://southbowiesharks.org/winter-sports-are-open/sbbgcc-basketball/">Check Sharks winter basketball</a>
            </li>
            <li>
              <strong>Indoor fitness and athletic development.</strong> Fit &amp; Flip offers {FIT_AND_FLIP_AGE_GROUPS}.
              All classes combine strength work, jumps, and tumbling. Check dates for a single class
              or compare times for weekly enrollment.{' '}
              <Link to={FIT_AND_FLIP_DROP_IN_HREF}>Check Fit &amp; Flip drop-in dates</Link> ·{' '}
              <Link to="/fit-and-flip#fit-flip-schedule">See weekly Fit &amp; Flip times</Link>
            </li>
          </ul>
          <h3 id="youth-ice-hockey" className="athletic-guide-subheading scroll-mt-24">Youth ice hockey in Bowie</h3>
          <p>
            If your child is new to the ice, try a{' '}
            <a href="https://www.cityofbowie.org/650/Public-Skating-Sessions">public skating session</a> at Bowie Ice
            Arena or build basic skills in the city’s{' '}
            <a href="https://www.cityofbowie.org/485/Lessons-Camps">Learn-to-Skate group lessons</a>. Once they can
            skate, Bowie Hockey Club’s{' '}
            <a href="https://www.bowiehockey.org/program/bhc-learn-to-play/13025">Future Bruins Learn-to-Play program</a>{' '}
            introduces hockey skating and stickhandling. Ask the club which session fits your child’s age and skills.
          </p>
          <p>
            The club’s{' '}
            <a href="https://www.bowiehockey.org/program/bhc-recreational-program/12276">recreational hockey program</a>{' '}
            lists coed divisions for ages 4–18 and requires no tryout. The club expects basic skating skills and
            welcomes players who are new to hockey. Check division and equipment requirements with the club.
          </p>
        </section>

        <section id="choose-an-activity">
          <h2>Choose an activity your child wants to come back to</h2>
          <p>
            If your child keeps asking when they can play a game, look for a recreational team. Ask how much time
            beginners spend practicing and playing. If they’re drawn to running or jumping, track and field gives
            them a chance to try individual events in a team setting.
          </p>
          <p>
            If they keep talking about learning a cartwheel,{' '}
            <a href="#youth-gymnastics-classes">compare gymnastics classes near Bowie</a>.
            For ages 2–5, see <Link to={PRESCHOOL_GYMNASTICS_GUIDE.path}>what children learn in preschool gymnastics</Link>.
            {' '}For a class focused on floor and track skills, <Link to={`${GYMNASTICS_VS_TUMBLING_GUIDE.path}#nearby-tumbling-classes`}>choose a Vortex tumbling pathway near Bowie</Link>.
          </p>
          <p>
            If they want to get stronger or move with more control, look for coached youth fitness. Fit &amp; Flip
            combines strength work, jumps, and gymnastics-inspired movement. It can give a beginner a place to start
            or support a child who already plays a sport. <Link to="/fit-and-flip">Explore Fit &amp; Flip</Link> or{' '}
            <Link to={FIT_AND_FLIP_DROP_IN_HREF}>check dates for a single Fit &amp; Flip class</Link>.
          </p>
          <p>
            A single-day class gives your child a chance to try an activity before committing to a weekly schedule.{' '}
            <Link to="/drop-in">See the current Vortex drop-in listings</Link>.
          </p>
          <h3 id="first-sports-ages-2-5" className="athletic-guide-subheading scroll-mt-24">
            First sports classes for ages 2–5 in Bowie
          </h3>
          <ul>
            <li>
              <strong>Gymnastics with a caregiver, ages 2–3.</strong> In Dirt Devils at Vortex, plan to join your
              child on the floor as they practice balancing, rolling, and jumping. Children must be potty
              trained for a trial.
            </li>
            <li>
              <strong>Group gymnastics, ages 4–5.</strong> In Twisters at Vortex, a coach shows the group what to
              try. Children practice simple shapes and landings and take turns.{' '}
              <Link to="/gymnastics#preschool">Compare Dirt Devils and Twisters</Link>.
            </li>
            <li>
              <strong>Starting with a ball.</strong> BallerTykes Rookies introduces basketball through games for
              ages 2–3. Bowie Community Center’s preschool soccer class teaches kicking, passing, and dribbling
              for ages 3–5.{' '}
              <a href="https://www.ballertykes.com/register">Check BallerTykes dates in Bowie</a> ·{' '}
              <a href="https://www.pgparks.com/your-guide">Find preschool soccer in the county guide</a>
            </li>
          </ul>
          <p className="mt-4">
            Before booking, confirm the age cutoff, whether an adult joins the class, and what your child should
            bring. <Link to="/gymnastics#first-visit">See what to expect at a first Vortex gymnastics class</Link>.
          </p>
        </section>

        <section id="compare-athletic-training">
          <h2>Compare youth fitness and athletic training in Bowie</h2>
          <p>
            If you’re comparing Vortex with Redline Athletics or The GOAT Lab, start with your child’s goal:
            strength for a sport, gymnastics skills, or a mix of both. Check the age range, the actual class
            activities, and how beginners start rather than choosing by a program name alone.
          </p>
          <p>
            <strong>At Vortex, Fit &amp; Flip combines coached strength work, jumps, and gymnastics-inspired body control.</strong>{' '}
            We offer {FIT_AND_FLIP_AGE_GROUPS}. All classes last 90 minutes. Beginners can start with a class,
            and families can choose a single visit or weekly enrollment.
          </p>
          <p>
            <Link to="/fit-and-flip#fit-flip-class-example">See a Fit &amp; Flip class example</Link> ·{' '}
            <Link to={FIT_AND_FLIP_DROP_IN_HREF}>Check Fit &amp; Flip trial and drop-in dates</Link> ·{' '}
            <Link to="/fit-and-flip#fit-flip-class-pricing">Compare Vortex Fit &amp; Flip prices</Link>
          </p>
          <p>
            Want to concentrate on gymnastics skills instead?{' '}
            <Link to="/gymnastics#class-placement">See Vortex’s developmental gymnastics levels</Link>.
          </p>
          <h3 id="high-school-sports-training" className="athletic-guide-subheading scroll-mt-24">
            Sports performance training for high school athletes
          </h3>
          <p>
            Fit &amp; Flip enrolls through age 15. For ages 16–17,{' '}
            <Link to="/gymnastics#teen">see Vortex’s gymnastics options for teens</Link>.
            If your teen wants sport-specific strength or speed work,{' '}
            <Link to={CONTACT_INQUIRY_PATH}>ask Vortex about training for your teen</Link> before booking.
            Share their goals, experience, and practice schedule so we can confirm whether a current class fits.
          </p>
        </section>

        <section id="youth-team-training">
          <h2>Youth sports team training in Bowie</h2>
          <p>
            Athletes can attend Vortex’s weekly Fit &amp; Flip group classes alongside their team practices
            to work on strength, jumps, and body control.{' '}
            <Link to="/fit-and-flip#fit-flip-schedule">See recurring Fit &amp; Flip class times</Link>.
          </p>
          <p>
            For a whole roster, <Link to={CONTACT_INQUIRY_PATH}>ask Vortex about your team’s training goals</Link>.
            Include the sport, roster size, age range, goals, and possible dates. We’ll confirm whether current
            classes or available arrangements fit your group before you make plans.
          </p>
        </section>

        <section id="fitness-without-a-team">
          <h2>Fitness without joining a team</h2>
          <p>
            A weekly class teaches skills in stages. A movement session or open gym gives kids a way to be active
            on days that work for your family.
          </p>
          <ul>
            <li>
              <strong>Coached gymnastics for kids and teens.</strong> Vortex’s beginner Tornadoes classes teach
              rolls, cartwheels, and landings. First-time gymnasts ages 6–17 can look for a trial. Teens who have
              trained before can look for a placement assessment.{' '}
              <Link to="/gymnastics#teen">See gymnastics options for teens</Link> ·{' '}
              <Link to="/gymnastics#first-visit">Find a first gymnastics class</Link>
            </li>
            <li>
              <strong>Recreational open gym for older kids.</strong> South Bowie Community Center lists separate
              Pre-Teen Night sessions for ages 10–12 and Teen Night sessions for ages 13–17. Check current open gym
              hours and admission before you go.{' '}
              <a href="https://www.pgparks.com/facilities/south-bowie-community-center">See South Bowie’s open gym hours</a>
            </li>
            <li>
              <strong>Playful movement for younger children.</strong> Bowie’s Wiggle and Giggle sessions are designed
              for ages 1–6, and children ages 7–10 can also participate. Individual sessions can feature dance, yoga,
              tumbling, or other movement activities.{' '}
              <a href="https://www.cityofbowie.org/278/Programs-at-the-Gym">Check Bowie’s upcoming movement sessions</a>
            </li>
          </ul>
          <h3 id="parkour-and-ninja" className="athletic-guide-subheading scroll-mt-24">
            Parkour, ninja classes, and obstacle courses near Bowie
          </h3>
          <p>
            Parkour, ninja courses, and gymnastics can all involve jumping, balancing, and controlling a landing.
            The class format matters: obstacle-course play and coached skill practice offer different experiences.
            Vortex’s Fit &amp; Flip focuses on coached strength, jumping, and tumbling for ages {fitFlipAges}.
            If those are the skills your child enjoys,{' '}
            <Link to="/fit-and-flip#body-control">see Vortex’s body-control training</Link> or{' '}
            <Link to="/fit-and-flip#training-fit">find a first Fit &amp; Flip class</Link>.
          </p>
          <h3 id="teen-fitness-rooms" className="athletic-guide-subheading scroll-mt-24">
            Which gyms in Bowie can teens use?
          </h3>
          <p>
            Teens ages 13–17 who live in Prince George’s or Montgomery County can use the fitness rooms at{' '}
            <a href="https://www.pgparks.com/facilities/bowie-community-center">Bowie Community Center</a> and{' '}
            <a href="https://www.pgparks.com/facilities/south-bowie-community-center">South Bowie Community Center</a>{' '}
            with a free Youth ID. Ages 13–15 need supervision from an adult with a valid fitness pass.{' '}
            <a href="https://www.pgparks.com/facilities-rentals/community-center-fees">Check the county’s Youth ID rules</a>.
          </p>
          <p>
            The <a href="https://www.cityofbowie.org/104/Gymnasium">city-run Bowie Gymnasium</a> offers court
            activities and has no fitness equipment. For a coached option, Vortex’s 90-minute Cyclones classes
            for teens include strength work, jumps, and tumbling.{' '}
            <Link to="/fit-and-flip#fit-flip-schedule">See weekly Cyclones class times</Link>.
          </p>
        </section>

        <section id="homeschool-pe">
          <h2>Homeschool gymnastics and PE near Bowie</h2>
          <p>
            Homeschool families can use Vortex’s regular class schedule to choose gymnastics by age and
            experience. Start with preschool gymnastics for ages 2–5 or a developmental class for a school-age
            child. Check the published times rather than assuming a daytime homeschool session is available.
          </p>
          <p>
            <Link to="/gymnastics#youth-gymnastics-schedule">Check Vortex’s weekly gymnastics times</Link> ·{' '}
            <Link to="/gymnastics#first-visit">Find a gymnastics trial</Link> ·{' '}
            <Link to={DEVELOPMENTAL_GYMNASTICS_DROP_IN_HREF}>Browse youth gymnastics drop-in classes</Link>
          </p>
          <p>
            Planning for a homeschool group or co-op?{' '}
            <Link to={CONTACT_INQUIRY_PATH}>Ask Vortex about your homeschool group</Link> with the ages,
            group size, and preferred times so we can confirm what is available.
          </p>
        </section>

        <section id="before-signup">
          <h2>Plan your first Vortex class</h2>
          <ul>
            <li><strong>Starting group.</strong> Ask whether placement depends on age, grade, or experience, and what the first session looks like for a beginner.</li>
            <li><strong>Weekly schedule.</strong> Compare practice and game times, where sessions take place, and which days work for your family.</li>
            <li><strong>Total cost.</strong> Check whether uniforms, equipment, membership, or competition fees are included. See <Link to="/gymnastics#youth-gymnastics-pricing">youth gymnastics prices</Link> for weekly classes and drop-ins. <Link to="/fit-and-flip#fit-flip-class-pricing">Compare Fit &amp; Flip prices</Link> for youth strength and fitness.</li>
            <li><strong>First visit.</strong> Ask whether your child can observe, try a session, or start with a shorter program.</li>
            <li>
              <strong>Accommodations.</strong> If your child needs a disability accommodation for a county recreation
              program, register at least two weeks before it starts so you can request support.{' '}
              <a href="https://www.pgparks.com/things-to-do/disability-services">See county accommodation requests</a>
            </li>
          </ul>
        </section>

        <section id="lower-cost-youth-sports">
          <h2>Where to find lower-cost youth sports and fitness</h2>
          <ul>
            <li>
              <strong>Bowie City Gymnasium and Ice Arena.</strong> Families who live within city limits and
              receive a qualifying benefit can apply for 50% off eligible city-run youth camps and classes
              at these facilities.{' '}
              <a href="https://www.cityofbowie.org/2987/Reduced-Fees-Program">Check Bowie’s reduced-fee eligibility and application</a>
            </li>
            <li>
              <strong>Prince George’s County recreation.</strong> County residents experiencing financial hardship
              can apply for help with eligible recreation programs that cost more than $35, including some
              gymnastics classes and group swim lessons. The county excludes sports team registrations and
              programs run by Boys &amp; Girls Clubs.{' '}
              <a href="https://www.pgparks.com/things-to-do/fee-assistance-scholarships">Check county fee assistance and how to apply</a>
            </li>
          </ul>
          <p className="mt-4">
            At Vortex, eligible athletes ages {fitFlipAges} can <Link to="/fit-and-flip#training-fit">look for a free Fit &amp; Flip trial</Link>.
          </p>
        </section>

        <aside className="athletic-guide-next" aria-labelledby="bowie-youth-sports-next">
          <h2 id="bowie-youth-sports-next">Find a class at Vortex</h2>
          <p>Start with a gymnastics trial or a Fit &amp; Flip class matched to your child’s age and experience. For help judging whether training fits alongside a sport, read the <Link to={ATHLETIC_DEVELOPMENT_GUIDE.path}>parent guide to athletic development</Link>.</p>
          <div className="athletic-guide-actions">
            <Link className="np-button" to="/gymnastics#first-visit" data-analytics-cta="free_trial_section" data-analytics-section="bowie_youth_sports_guide">
              Find a Vortex gymnastics trial <ArrowUpRight size={17} aria-hidden="true" />
            </Link>
            <Link className="athletic-guide-trial" to="/fit-and-flip#training-fit" data-analytics-cta="free_trial_section" data-analytics-section="bowie_youth_sports_guide">Try Vortex Fit &amp; Flip</Link>
            <Link className="athletic-guide-trial" to="/read-board">Browse Vortex classes and schedules</Link>
          </div>
        </aside>
      </div>
    </article>
  )
}

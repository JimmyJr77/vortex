import { fitFlipAges } from '../../config/januarySchedule'
import { useEffect } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ArrowUpRight } from 'lucide-react'
import { ATHLETIC_DEVELOPMENT_GUIDE } from '../../config/athleticDevelopmentGuide'
import { FIT_AND_FLIP_AGE_GROUPS } from '../../config/fitAndFlipCopy'
import { BOWIE_YOUTH_SPORTS_GUIDE } from '../../config/bowieYouthSportsGuide'
import { CONTACT_INQUIRY_PATH } from '../../config/contact'
import trainingFilm from '../../config/publicTrainingVideo.json'
import { FIT_AND_FLIP_DROP_IN_HREF } from '../../utils/publicBookingPrograms'
import GuideBreadcrumb from './GuideBreadcrumb'
import GuideByline from './GuideByline'
import './AthleticDevelopmentGuide.css'

const sections = [
  { id: 'when-to-start-athletic-development', label: 'When to start athletic development' },
  { id: 'youth-sports', label: 'How it fits with youth sports' },
  { id: 'sports-season', label: 'Training around practices and games' },
  { id: 'movement-examples', label: 'Eight qualities of athleticism' },
  { id: 'youth-plyometrics', label: 'How coaches introduce plyometrics' },
  { id: 'speed-vs-agility', label: 'Speed, direction changes, and reacting' },
  { id: 'movement-progression', label: 'How coaches progress a movement' },
  { id: 'balance-during-a-growth-spurt', label: 'Balance during a growth spurt' },
  { id: 'strength-training-readiness', label: 'When to start strength training' },
  { id: 'first-class', label: 'What to watch for in class' },
  { id: 'progress', label: 'How coaches check progress' },
  { id: 'youth-performance-assessment', label: 'First class or performance assessment' },
  { id: 'questions', label: 'Questions for the coach' },
] as const

export default function AthleticDevelopmentGuide() {
  const { hash } = useLocation()
  useEffect(() => {
    if (!hash) return
    const frame = requestAnimationFrame(() => {
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start', behavior: 'instant' })
    })
    return () => cancelAnimationFrame(frame)
  }, [hash])

  return (
    <article className="athletic-guide" aria-labelledby="athletic-guide-title">
      <header className="athletic-guide-hero">
        <div className="athletic-guide-shell athletic-guide-intro">
          <div>
            <GuideBreadcrumb guideLabel={ATHLETIC_DEVELOPMENT_GUIDE.breadcrumbLabel} />
            <h1 id="athletic-guide-title">{ATHLETIC_DEVELOPMENT_GUIDE.heading}</h1>
            <p className="athletic-guide-lead">
              Athleticism development is the practice of building movement skills that children can use in
              sports and active play. At Vortex in Bowie, Fit &amp; Flip gives ages {fitFlipAges} coached practice in
              strength, jumping, and gymnastics-inspired body control. See how our training approach builds
              skills over time and what to look for in your child’s first class.
            </p>
            <GuideByline datePublished={ATHLETIC_DEVELOPMENT_GUIDE.datePublished} dateModified={ATHLETIC_DEVELOPMENT_GUIDE.dateModified} />
            <div className="athletic-guide-actions">
              <Link className="np-button" to="/fit-and-flip#training-fit" data-analytics-cta="guide_start_training" data-analytics-section="athletic_development_guide">
                Find a Vortex Fit &amp; Flip trial <ArrowUpRight size={17} aria-hidden="true" />
              </Link>
              <Link className="athletic-guide-trial" to="/fit-and-flip#fit-flip-schedule" data-analytics-cta="guide_explore_program" data-analytics-section="athletic_development_guide">
                See Vortex class times
              </Link>
            </div>
          </div>
          <img
            className="athletic-guide-image"
            src={ATHLETIC_DEVELOPMENT_GUIDE.image}
            srcSet={ATHLETIC_DEVELOPMENT_GUIDE.imageSrcSet}
            sizes="(max-width: 760px) 91vw, (max-width: 1200px) 42vw, 520px"
            alt={ATHLETIC_DEVELOPMENT_GUIDE.imageAlt}
            width={1536}
            height={1024}
            fetchPriority="high"
          />
        </div>
      </header>

      <div className="athletic-guide-body">
        <nav className="athletic-guide-index" aria-label="In this guide">
          <ul>
            {sections.map(({ id, label }) => <li key={id}><a href={'#' + id}>{label}</a></li>)}
          </ul>
        </nav>

        <section id="when-to-start-athletic-development">
          <h2>When can children start building athleticism?</h2>
          <p>
            Children can build athleticism through play before they join a team or take a class. Hopping, balancing,
            and playing catch help them get comfortable moving in different ways. The U.S. National Youth Sports
            Strategy calls the ability and confidence to use those skills across activities{' '}
            <a href="https://odphp.health.gov/sites/default/files/2019-10/National_Youth_Sports_Strategy.pdf#page=55">physical literacy</a>.
          </p>
          <p>
            When choosing a class, use the age range to find an option and ask what your child would try first.
            Children develop at different rates, so look for activities that fit their current skills.{' '}
            <a href="https://www.healthychildren.org/english/healthy-living/sports/pages/is-your-child-ready-for-sports.aspx">Read the American Academy of Pediatrics’ guidance on sports readiness</a>.
          </p>
          <ul>
            <li>
              <strong>Ages 2–5.</strong> Look for time to explore and short demonstrations your child can copy.{' '}
              <Link to={`${BOWIE_YOUTH_SPORTS_GUIDE.path}#first-sports-ages-2-5`}>Compare first sports classes in Bowie</Link>.
            </li>
            <li>
              <strong>Ages 6–7.</strong> Look for a class that gives your child time to practice one skill at a time.
              In beginner Tornadoes gymnastics, they can work on rolls and controlled landings.{' '}
              <Link to="/gymnastics#beginner">See beginner gymnastics</Link>.
            </li>
            <li>
              <strong>Ages {fitFlipAges}.</strong> A coach can help your child work toward a goal such as landing a jump in
              balance. Fit &amp; Flip offers {FIT_AND_FLIP_AGE_GROUPS}.{' '}
              <Link to="/fit-and-flip#training-fit">Find a first Fit &amp; Flip class</Link>.
            </li>
            <li>
              <strong>Ages 16–17.</strong> Ask what the coach works on with high school athletes and how the sessions
              fit around practices and games.{' '}
              <Link to={`${BOWIE_YOUTH_SPORTS_GUIDE.path}#high-school-sports-training`}>Compare Bowie training for high school athletes</Link>.
            </li>
          </ul>
        </section>

        <section id="youth-sports">
          <h2>How athletic development fits alongside youth sports</h2>
          <p>
            At basketball practice, a player learns to read a defender and decide when to pass. In an athletic
            development class, they can spend time on the movement underneath that play, such as stopping under
            control before changing direction. A gymnast uses a similar skill when they slow down into a steady landing.
          </p>
          <p>
            Strength helps athletes produce and absorb force. Explosiveness helps them use it quickly for a first step
            or takeoff. Body control helps them stay balanced and organized as they move. These qualities work
            together across sports, and each sport still needs practice of its own skills.
          </p>
          <p>
            Children who aren’t on a team can start with active play or a coached class they enjoy. For nearby choices,
            see our <Link to={BOWIE_YOUTH_SPORTS_GUIDE.path}>guide to Bowie youth sports</Link>.
          </p>
        </section>

        <section id="sports-season">
          <h2>Athletic training during and between sports seasons</h2>
          <p>
            Before adding a class, put practices, games, PE, and other activities on one calendar. Leave time for
            rest and tell the training coach what the full week looks like. The American Academy of Pediatrics
            emphasizes balancing how much young athletes train with enough time to recover.
          </p>
          <ul>
            <li>
              <strong>During a busy season.</strong> If a basketball player has team practice and a weekend
              tournament, ask the coach whether to keep the session light or skip it that week. If they train,
              they might rehearse a familiar balanced stop at a comfortable pace.
            </li>
            <li>
              <strong>Between seasons.</strong> With fewer team commitments, ask your child to pick one
              movement to build. A coach can use that same balanced stop as a starting point and add a
              change of direction once the athlete can repeat it consistently.
            </li>
          </ul>
          <p className="mt-4">
            The week’s schedule helps the coach decide when to keep a movement familiar and when to progress it.
            See how Fit &amp; Flip coaches <Link to="/fit-and-flip#fit-flip-class-example">build a class around one movement</Link>{' '}
            or <Link to="/fit-and-flip#conditioning">adjust the pace of a conditioning drill</Link>.
            {' '}For older teens, <Link to={`${BOWIE_YOUTH_SPORTS_GUIDE.path}#high-school-sports-training`}>compare sports training for ages 16–17 near Bowie</Link>.
          </p>
        </section>

        <section id="movement-examples">
          <h2>Eight qualities of youth athleticism</h2>
          <p>
            Vortex’s Athleticism Accelerator framework names eight qualities coaches develop. One movement can
            involve several of them. For example, landing a jump takes both strength to absorb force and
            balance to stay steady.
          </p>
          <ul>
            <li><strong>Strength.</strong> Produce and resist force. A child might practice lowering and standing in a bodyweight squat before a coach adds resistance.</li>
            <li><strong>Explosiveness.</strong> Use force quickly. A coach might ask a child to take off crisply in a short jump and rest before the next attempt.</li>
            <li><strong>Speed.</strong> Move quickly with consistent technique. A coach might watch the first few steps of a short sprint to see what stays steady as the child accelerates.</li>
            <li><strong>Agility.</strong> Slow down, redirect, and respond to a cue. A child might learn a planned turn before reacting to the coach’s signal for which way to go.</li>
            <li><strong>Flexibility and mobility.</strong> Reach a useful position and control it. A coach might use a shallow lunge with a reach, then adjust the depth as the child gains control.</li>
            <li><strong>Balance.</strong> Maintain or regain stability. A child might step onto one foot and practice getting steady enough to hold the position.</li>
            <li><strong>Coordination.</strong> Time the movement of different body parts. A coach might use skipping to help a child match the rhythm of their arms and legs.</li>
            <li><strong>Body control.</strong> Manage where the body is in space. A child might learn to hold a tucked shape through a roll and finish in a stable position.</li>
          </ul>
          <p>See how Vortex teaches <Link to="/fit-and-flip#strength">youth strength training in Fit &amp; Flip</Link>.</p>
        </section>

        <section id="youth-plyometrics">
          <h2>How coaches introduce youth plyometrics</h2>
          <p>
            Plyometrics help athletes produce force quickly. In a rebound hop, for example, the muscles absorb
            force as the feet touch down and quickly produce force for the next takeoff. A coach can change how
            demanding the drill is by changing the height, speed, or number of contacts.
          </p>
          <p>
            Vortex’s coaching library includes a jump-and-hold progression. An athlete starts by landing and holding
            their balance. Once they can repeat that landing, the coach may introduce one small rebound and ask for
            a steady finish. If the athlete loses balance, the coach can go back to the simpler landing.
          </p>
          <p>
            If you’re choosing a class, ask what the coach wants to see before moving your child to faster or
            more demanding jumps, and how they adjust when landings change as your child tires.{' '}
            <a href="https://www.nsca.com/globalassets/about/position-statements/position_stand_youth_resistance_training---2009.pdf">Read the NSCA’s guidance on youth training</a>.
            {' '}<Link to="/fit-and-flip#explosiveness">See how Fit &amp; Flip teaches jumps and landings</Link>{' '}
            or <Link to="/fit-and-flip#training-fit">find a first class for ages {fitFlipAges}</Link>.
          </p>
        </section>

        <section id="speed-vs-agility">
          <h2>How speed and agility show up in youth sports</h2>
          <p>
            In a straight sprint, an athlete knows where they’re going. In basketball, a defender reads the
            other player, chooses a direction, and then pushes off. Vortex’s coaching library works on those
            demands in three ways.
          </p>
          <ul>
            <li>
              <strong>First-step acceleration.</strong> In a two-point start, the coach watches whether the
              athlete pushes into their first two steps without rocking backward.{' '}
              <a href="#progress">See how a coach can check progress on a sprint start</a>.
            </li>
            <li>
              <strong>Planned change of direction.</strong> The athlete knows the marked exit before they run.
              The coach watches whether the athlete slows before the cone and pushes off along that path.
            </li>
            <li>
              <strong>Reactive agility.</strong> In a mirror shuffle, the athlete follows the coach’s first
              sideways movement and responds when the coach reverses direction. The coach can see whether
              the athlete reads each cue and finishes with a controlled stop.
            </li>
          </ul>
          <p className="mt-4">
            A defender can practice braking in the gym, then learn which movements to read from an opponent
            in team practice. Researchers also use separate tests for planned and reactive agility in youth
            team sports.{' '}
            <a href="https://pmc.ncbi.nlm.nih.gov/articles/PMC9465760/">See the study on reactive agility in young athletes</a>.
          </p>
          <div id="soccer-speed-and-agility" className="scroll-mt-24">
            <h3 className="athletic-guide-subheading">Speed and agility for youth soccer</h3>
            <p>
              When a loose ball deflects, a player may need to push off quickly, slow down, and turn to reach it.
              In a conditioning class, a coach can rehearse that movement with a short start and a turn at a cone.
              Watch for the athlete’s plant and push away from the cone.{' '}
              <Link to={`${trainingFilm.path}#change-of-direction`}>See a change of direction in the Vortex training film</Link>.
            </p>
            <p>
              How players slowed down and sped up again helped explain their times on a direction-change test
              in a <a href="https://pubmed.ncbi.nlm.nih.gov/40293724/">study of junior high soccer players</a>.
              In soccer practice, players put those movements together with a ball touch and a decision
              about where to dribble or pass.{' '}
              <a href="https://bowiesoccer.com/programs/">See Bowie FC’s soccer skills programs</a>.
            </p>
            <p>
              For coached strength, jumps, and movement work alongside soccer, Fit &amp; Flip offers
              {' '}{FIT_AND_FLIP_AGE_GROUPS} in Bowie.{' '}
              <Link to="/fit-and-flip#fit-flip-schedule">See weekly Fit &amp; Flip times for all age groups</Link>.
            </p>
          </div>
        </section>

        <section id="movement-progression">
          <h2>How Vortex coaches progress a movement</h2>
          <p>
            Vortex uses four stages to teach movement. Here’s how a coach might take one athlete from a balanced
            stop to changing direction on a cue.
          </p>
          <ol>
            <li><strong>Control.</strong> The athlete approaches a line at an easy pace and comes to a balanced stop.</li>
            <li><strong>Produce.</strong> The coach asks for a quicker start from the same spot and checks whether the athlete can keep the stop steady.</li>
            <li><strong>Redirect.</strong> The athlete slows, plants, and changes direction toward a cone chosen in advance.</li>
            <li><strong>React.</strong> The athlete approaches the same area and responds when the coach signals which of two cones to move toward.</li>
          </ol>
          <p>
            The coach changes one demand at a time once the athlete can repeat the movement with control. Two
            children of the same age may practice different versions at the same station based on what each can
            do consistently.
          </p>
          <div id="balance-during-a-growth-spurt" className="scroll-mt-24">
            <h3 className="athletic-guide-subheading">What if my child’s balance changes during a growth spurt?</h3>
            <p>
              The American Academy of Pediatrics notes that a growth spurt can affect balance and coordination.
              If your child has trouble with a landing they usually control, tell the coach which movement
              changed. The coach might switch to a smaller hop and ask your child to pause on two feet after
              landing before increasing the height.{' '}
              <a href="https://www.healthychildren.org/english/healthy-living/sports/pages/is-your-child-ready-for-sports.aspx">Read the American Academy of Pediatrics’ sports-readiness guidance</a>.
            </p>
          </div>
        </section>

        <section id="strength-training-readiness">
          <h2>When is a child ready to start strength training?</h2>
          <p>
            Look at how your child responds to instruction. Can they listen to a coach’s directions, wait for
            their turn, and try an adjustment when the coach gives feedback? A qualified coach can match the
            exercise to the child’s current ability and start with bodyweight movements, such as a squat.
            Read more in the <a href="https://www.sportsmed.org/youth-strength-training">American Orthopaedic Society for Sports Medicine’s youth strength training guidance</a>.
          </p>
          <h3>Do kids need weights to get stronger?</h3>
          <p>
            The CDC lists climbing and gymnastics as ways younger children build strength through play.
            In a coached class, a child can get feedback on one movement and practice it before increasing the difficulty.
            {' '}<a href="https://www.cdc.gov/physical-activity-basics/guidelines/children.html">CDC guidance on age-appropriate activity</a>
          </p>
          <h3 className="athletic-guide-subheading">What coaches look for before adding weight</h3>
          <p>
            A coach might teach a hip hinge by having an athlete move their hips back, then stand tall again.
            The coach watches whether the athlete can repeat the motion while keeping their balance and controlling
            the return to standing. Once the motion is consistent, the coach might add a light kettlebell for a
            controlled lift and lower, then check whether the movement stays steady.{' '}
            <a href="https://www.healthychildren.org/English/healthy-living/sports/Pages/Strength-Training.aspx">Read the American Academy of Pediatrics’ guidance on adding resistance</a>.
          </p>
          <p>
            A kettlebell swing uses the hip hinge to produce power. Watch how the athlete straightens
            at the hips to move the weight.{' '}
            <Link to={`${trainingFilm.path}#strength-and-handstand`}>See a kettlebell swing in the Vortex training film</Link>.
          </p>
          <p>
            At Vortex, Fit &amp; Flip offers {FIT_AND_FLIP_AGE_GROUPS}. Ask the coach what movement
            your child would start with.
            {' '}<Link to="/fit-and-flip#training-fit">See Fit &amp; Flip options for beginners</Link>.
          </p>
        </section>

        <section id="first-class">
          <h2>What to watch for in a first class</h2>
          <p>
            Look for a coach who explains the task, watches your child try it, and makes a useful adjustment.
            The American Academy of Pediatrics emphasizes proper technique and qualified supervision in youth
            strength training. In practice, you can look for these signs.
          </p>
          <ol>
            <li><strong>Preparation has a purpose.</strong> The warm-up rehearses a pattern athletes will use later, such as slowing into a balanced stop before adding speed.</li>
            <li><strong>Difficulty matches the child.</strong> The coach can make a drill simpler or change the equipment if a child is still learning the movement.</li>
            <li><strong>There’s time for feedback and recovery.</strong> Children get a clear cue and a chance to try it on the next attempt. When attempts get rushed, the coach can pause or adapt the task.</li>
            <li><strong>Control comes before progression.</strong> The coach looks for a repeatable starting skill before adding speed, resistance, or a more difficult landing.</li>
          </ol>
        </section>

        <section id="progress">
          <h2>How coaches measure progress in youth athletic development</h2>
          <p>
            Time, distance, and weight can show one part of progress. A coach can also track whether a child
            can repeat the same movement with more control. The National Strength and Conditioning Association
            recommends evaluating both how a child moves and what the movement achieves in its
            {' '}<a href="https://www.nsca.com/globalassets/education/nsca_position_statement_on_ltad.pdf">position statement on long-term athletic development (PDF)</a>.
          </p>
          <h3 className="athletic-guide-subheading">The first two steps of a sprint</h3>
          <p>
            In one example from Vortex’s Athleticism Accelerator coaching library, the athlete starts still
            with one foot ahead of the other. The coach cues them to push the floor behind them and watches
            the first two steps.
          </p>
          <ul>
            <li><strong>Record the starting point.</strong> The coach notes how often the athlete can push forward without rocking back first or reaching for a longer step.</li>
            <li><strong>Repeat the same task.</strong> On a later visit, the coach uses the same setup and cue and counts controlled starts out of the attempts the athlete makes.</li>
            <li><strong>Decide what to practice next.</strong> If the athlete still reaches on most attempts, the coach can keep working on the same cue. If the push is steady more often, the coach can consider a longer start.</li>
          </ul>
          <p className="mt-4">
            After class, ask the coach which movement they’d check again and what change they’d look for.
            Ask your child what felt easier and what they’d like to practice again.
          </p>
          <div id="youth-performance-assessment" className="scroll-mt-24">
            <h3 className="athletic-guide-subheading">Should my child start with a class or a performance assessment?</h3>
            <p>
              Start with a class if you want to see how your child responds to coaching and whether they enjoy
              the activities. A Fit &amp; Flip trial is a regular 90-minute class. We offer {FIT_AND_FLIP_AGE_GROUPS}.{' '}
              <Link to="/fit-and-flip#training-fit">See what to expect in a Fit &amp; Flip trial</Link>.
            </p>
            <p>
              If you’re deciding what your child should work on next, ask what a separate assessment would
              measure and how that would change their training. For help choosing a Vortex starting group,{' '}
              <Link to={CONTACT_INQUIRY_PATH}>ask Vortex about your child’s training goals</Link>.
              Share their age, experience, and current sports schedule; we can help you check class fit before booking.
            </p>
            <p>
              A test score reflects what an athlete did that day. Before booking, ask how the result would
              change what your child practices next.{' '}
              <a href="https://www.nsca.com/contentassets/ab5588fbc53347ee85929947645c8011/coach5.3.7-using-ltad-to-program-for-a-middle-school-athlete-and-a-high-school-athlete-part-2creating-a-developmentally-appropriate-strength-and-conditioning-program.pdf">Read the NSCA’s guidance on youth testing</a>.
            </p>
          </div>
        </section>

        <section id="questions">
          <h2>Questions to ask a coach before enrolling</h2>
          <ul>
            <li>How do you choose a starting level for a child who’s new to this type of training?</li>
            <li>What do you change if a movement is too hard for my child to repeat with control?</li>
            <li>How would you fit this class around my child’s other practices and games?</li>
          </ul>
          <p className="mt-4">
            If you’re choosing a class nearby, <Link to={`${BOWIE_YOUTH_SPORTS_GUIDE.path}#compare-athletic-training`}>see how Vortex fits your child’s training goals</Link> or <Link to="/fit-and-flip#training-fit">find a first Fit &amp; Flip class</Link>.
          </p>
        </section>

        <aside className="athletic-guide-next" aria-labelledby="athletic-guide-next-title">
          <h2 id="athletic-guide-next-title">See how Vortex approaches training</h2>
          <p>
            <Link to="/fit-and-flip" data-analytics-cta="explore_fit-flip" data-analytics-section="athletic_development_guide">Fit &amp; Flip in Bowie, Maryland</Link> combines coached strength work, explosive movement, and
            gymnastics-inspired body control. In our training approach, athletes prepare for the movements
            they’ll practice and work toward harder versions as their technique becomes more consistent.
          </p>
          <div className="athletic-guide-actions">
            <Link className="np-button" to="/fit-and-flip#fit-flip-schedule" data-analytics-cta="browse_classes" data-analytics-section="athletic_development_guide">
              See recurring Fit &amp; Flip times <ArrowUpRight size={17} aria-hidden="true" />
            </Link>
            <Link className="athletic-guide-trial" to="/fit-and-flip#training-fit" data-analytics-cta="free_trial_section" data-analytics-section="athletic_development_guide">
              Find a free Fit &amp; Flip trial <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
            <Link className="athletic-guide-trial" to={FIT_AND_FLIP_DROP_IN_HREF} data-analytics-cta="browse_drop_ins" data-analytics-section="athletic_development_guide">
              See Fit &amp; Flip drop-in dates <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
          </div>
        </aside>

        <section className="athletic-guide-sources" aria-labelledby="athletic-guide-sources-title">
          <h2 id="athletic-guide-sources-title">Further reading</h2>
          <ul>
            <li><a href="https://pubmed.ncbi.nlm.nih.gov/32457216/">American Academy of Pediatrics clinical report on youth resistance training</a></li>
            <li><a href="https://pubmed.ncbi.nlm.nih.gov/38247370/">American Academy of Pediatrics report on training load and recovery in youth sports</a></li>
            <li><a href="https://www.cdc.gov/physical-activity-basics/adding-children-adolescents/">CDC guidance on making physical activity part of a child’s life</a></li>
          </ul>
        </section>
      </div>
    </article>
  )
}

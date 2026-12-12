"use client";

import Image from "next/image";
import { useEffect, useState, type CSSProperties } from "react";
import { motion } from "motion/react";
import { ParticleFlow, Prism, Shader, Strands } from "shaders/react";
import Dither from "@/components/dither/Dither";
import { ShaderBackground } from "@/components/shader-background";

const HERO_HEADLINE_FIRST_LINE = "See the impact";
const HERO_HEADLINE = "See the impact before the change.";

const capabilities = [
  {
    number: "01",
    title: "Impact analysis",
    text: "See which systems and teams may be affected before a change is made.",
    mark: "impact",
    color: "#ff917c",
  },
  {
    number: "02",
    title: "Dependency mapping",
    text: "Make connections across code, infrastructure, and organizational context easier to see.",
    mark: "map",
    color: "#a995ff",
  },
  {
    number: "03",
    title: "What-if scenarios",
    text: "Explore a proposed change and compare possible outcomes before acting.",
    mark: "scenario",
    color: "#7fe0d0",
  },
];

const questions = [
  {
    q: "What is Y?",
    a: "Y is a concept for organizational change intelligence: a way to understand the relationships behind systems and decisions before making a change.",
  },
  {
    q: "Can Y analyze my systems today?",
    a: "Not yet. This site presents the product direction. It does not connect to repositories or inspect live systems.",
  },
  {
    q: "How does Y plan to use organizational context?",
    a: "A planned Mnema integration would bring relevant organizational knowledge and decisions into change assessment.",
  },
  {
    q: "Where can I follow the project?",
    a: "The project repository is the best place to follow development and see the current source code.",
  },
];

export default function Home() {
  const [openQuestion, setOpenQuestion] = useState<number | null>(0);
  const [typedHeadline, setTypedHeadline] = useState("");

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setTypedHeadline(HERO_HEADLINE);
      return;
    }

    let nextCharacter = 0;
    let timer = 0;
    const typeNextCharacter = () => {
      nextCharacter += 1;
      setTypedHeadline(HERO_HEADLINE.slice(0, nextCharacter));

      if (nextCharacter < HERO_HEADLINE.length) {
        const justTyped = HERO_HEADLINE[nextCharacter - 1];
        const delay = justTyped === " " ? 110 : 48 + Math.random() * 14;
        timer = window.setTimeout(typeNextCharacter, delay);
      }
    };

    timer = window.setTimeout(typeNextCharacter, 180);
    return () => window.clearTimeout(timer);
  }, []);

  const firstLine = typedHeadline.slice(0, HERO_HEADLINE_FIRST_LINE.length);
  const secondLineStarted = typedHeadline.length > HERO_HEADLINE_FIRST_LINE.length + 1;
  const secondLine = secondLineStarted
    ? HERO_HEADLINE.slice(HERO_HEADLINE_FIRST_LINE.length + 1, typedHeadline.length)
    : "";
  const complete = typedHeadline === HERO_HEADLINE;

  return (
    <main className="site-shell">
      <section className="hero shader-surface" id="top">
        <ShaderBackground className="shader-bg-layer" />
        <header className="nav-wrap">
          <a href="#top" className="brand" aria-label="Y home">
            <Image src="/y-logo.svg" alt="" aria-hidden width={34} height={30} />
          </a>
          <nav className="desktop-nav" aria-label="Main navigation">
            <a href="#capabilities">Capabilities</a>
            <a href="#approach">Approach</a>
            <a href="#faq">FAQ</a>
          </nav>
          <div className="nav-actions">
            <a className="nav-cta" href="#capabilities">Get started <span aria-hidden="true">↗</span></a>
          </div>
        </header>

        <div className="hero-content">
          <h1 aria-label="See the impact before the change.">
            <span aria-hidden="true" className="hero-title-line">
              {firstLine}{!secondLineStarted && <span className={`typing-caret ${complete ? "is-done" : "is-typing"}`} />}
            </span>
            <motion.span
              aria-hidden="true"
              className="hero-title-line"
              initial={{ opacity: 0, y: 14 }}
              animate={secondLineStarted ? { opacity: 1, y: 0 } : { opacity: 0, y: 14 }}
              transition={{ duration: 0.72, ease: [0.22, 1, 0.36, 1] }}
            >
              {secondLine}{secondLineStarted && <span className={`typing-caret ${complete ? "is-done" : "is-typing"}`} />}
            </motion.span>
          </h1>
          <motion.p
            className="hero-copy"
            aria-hidden={!complete}
            initial={{ opacity: 0, y: 12 }}
            animate={complete ? { opacity: 1, y: 0 } : { opacity: 0, y: 12 }}
            transition={{ duration: 0.72, delay: 0.18, ease: [0.22, 1, 0.36, 1] }}
          >
            Understand how decisions may affect your systems, teams, and the work around them.
          </motion.p>
          <motion.div
            className="hero-actions"
            aria-hidden={!complete}
            inert={!complete}
            style={{ pointerEvents: complete ? "auto" : "none" }}
            initial={{ opacity: 0, y: 12 }}
            animate={complete ? { opacity: 1, y: 0 } : { opacity: 0, y: 12 }}
            transition={{ duration: 0.78, delay: 0.38, ease: [0.22, 1, 0.36, 1] }}
          >
            <a className="button button-light" href="#approach">Explore Y <span aria-hidden="true">↘</span></a>
            <a className="text-link hero-secondary" href="#capabilities">Discover capabilities <span aria-hidden="true">→</span></a>
          </motion.div>
        </div>

        <a href="#story" className="scroll-cue"><span /> Scroll to explore</a>
      </section>

      <section className="story-section section-pad" id="story">
        <div className="story-prism" aria-hidden="true">
          <Shader className="story-prism-canvas">
            <Prism
              position={{ x: 0.025, y: 0.62 }}
              splitPosition={{ x: 0.34, y: 0.43 }}
              beamWidth={0.025}
              intensity={1.05}
              spread={0.48}
              softness={0.16}
              startFalloff={0.12}
              endFalloff={0.72}
              saturation={0.72}
              speed={0.025}
            />
          </Shader>
        </div>
        <div className="section-heading story-heading">
          <p className="eyebrow">THE BIGGER PICTURE</p>
          <h2>Change never<br className="desktop-break" /> happens in isolation.</h2>
          <p className="section-intro">Important context is often scattered across tools and teams. Y is designed to bring the relationships into view.</p>
        </div>
        <div className="story-grid">
          <article className="story-card story-card-problem">
            <span className="story-index">01 / THE CHALLENGE</span>
            <div className="story-graphic outcome-particleflow" aria-hidden="true">
              <Shader className="story-particleflow-canvas">
                <ParticleFlow
                  count={3200}
                  force={0.75}
                  swirl={18}
                  momentum={0.58}
                  ambient={0.2}
                  speed={0.8}
                  shape="comet"
                  size={1.15}
                  trails={0.32}
                  colorA="#8fe5d5"
                  colorB="#c2b1ff"
                  colorSpace="oklab"
                />
              </Shader>
            </div>
            <h3>Context gets lost.</h3>
            <p>Knowledge, decisions, and dependencies live in different places.</p>
          </article>
          <article className="story-card story-card-approach">
            <span className="story-index">02 / THE APPROACH</span>
            <div className="story-graphic approach-strands" aria-hidden="true">
              <Shader className="story-strands-canvas">
                <Strands
                  speed={0.42}
                  amplitude={1.4}
                  frequency={1.1}
                  lineCount={10}
                  lineWidth={0.075}
                  softness={0.14}
                  spread={0.58}
                  stops={[
                    { color: "#7fe0d0", position: 0 },
                    { color: "#a995ff", position: 0.5 },
                    { color: "#7fe0d0", position: 1 },
                  ]}
                  colorSpace="oklab"
                  colorScale={1}
                  colorVariance={0.55}
                  colorSpeed={0.34}
                  pinEdges
                  start={{ x: 0.04, y: 0.62 }}
                  end={{ x: 0.96, y: 0.38 }}
                />
              </Shader>
            </div>
            <h3>Relationships come together.</h3>
            <p>Y is planned to connect organizational context with system relationships.</p>
          </article>
          <article className="story-card story-card-outcome">
            <span className="story-index">03 / THE OUTCOME</span>
            <div className="story-graphic challenge-dither-stage" aria-hidden="true">
              <Dither
                className="challenge-dither"
                waveColor="#b21f7f"
                backgroundColor="transparent"
                ditherMode="bayer"
                waveSpeed={0.045}
                waveFrequency={3}
                waveAmplitude={0.3}
                colorNum={4}
                pixelSize={2}
                enableMouseInteraction
                mouseRadius={0.3}
                trail={0.45}
                clickRipple={false}
              />
            </div>
            <h3>Decisions gain context.</h3>
            <p>Review possible effects before you decide what to change.</p>
          </article>
        </div>
      </section>

      <section className="capabilities-section section-pad" id="capabilities">
        <div className="capabilities-top">
          <div>
            <p className="eyebrow">A CLEARER VIEW OF CHANGE</p>
            <h2>From uncertainty<br />to understanding.</h2>
          </div>
          <p className="section-intro">Three capabilities shape the Y concept: map what is connected, explore what may change, and make a more informed decision.</p>
        </div>
        <div className="capability-grid">
          {capabilities.map((feature) => (
            <article className={`capability-card capability-${feature.mark}`} key={feature.number}>
              <div className="capability-art" style={{ "--feature-color": feature.color } as CSSProperties & { "--feature-color": string }} aria-hidden="true">
                {feature.mark === "impact" && <div className="impact-art"><span /><span /><span /><span /><span /><span /><b /></div>}
                {feature.mark === "map" && <div className="map-art"><i /><i /><i /><i /><i /><i /><i /><i /><b /><b /><b /></div>}
                {feature.mark === "scenario" && <div className="scenario-art"><div /><div /><span>BEFORE</span><span>AFTER</span></div>}
                <span className="art-index">{feature.number}</span>
              </div>
              <div className="capability-copy">
                <p className="eyebrow">CAPABILITY {feature.number}</p>
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
              </div>
              <span className="card-arrow" aria-hidden="true">↗</span>
            </article>
          ))}
        </div>
        <p className="concept-note"><span /> Y is a product concept in development. These capabilities are planned, not live features.</p>
      </section>

      <section className="approach-section section-pad" id="approach">
        <div className="approach-visual" aria-hidden="true">
          <div className="approach-glow" />
          <div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="orbit orbit-three" />
          <div className="orbit-node node-one" /><div className="orbit-node node-two" /><div className="orbit-node node-three" />
          <div className="approach-core">Y</div>
          <div className="visual-caption">A CONNECTED VIEW OF CHANGE <span>↗</span></div>
        </div>
        <div className="approach-copy">
          <p className="eyebrow">THE PLATFORM</p>
          <h2>Make the next move with more context.</h2>
          <p className="section-intro">Y is being designed to connect the information behind a change and make its possible effects easier to explore.</p>
          <div className="principle-list">
            <article><span>01</span><div><h3>Connect context</h3><p>Bring relevant organizational knowledge and decisions into the picture.</p></div></article>
            <article><span>02</span><div><h3>Map dependencies</h3><p>See how services, systems, and teams relate to one another.</p></div></article>
            <article><span>03</span><div><h3>Explore outcomes</h3><p>Compare a proposed change with the current state before acting.</p></div></article>
          </div>
        </div>
      </section>

      <section className="example-section section-pad">
        <div className="example-heading">
          <p className="eyebrow">A SIMPLE EXAMPLE</p>
          <h2>What if the database changed?</h2>
          <p className="section-intro">A small change can reach further than expected. Y could help teams explore the connections before they commit.</p>
        </div>
        <div className="example-flow" aria-label="Illustrative example of an architecture change">
          <div className="architecture-card current-state">
            <span className="eyebrow">CURRENT STATE</span>
            <div className="system-node">Application</div><span className="connector">↓</span><div className="system-node">API</div><span className="connector">↓</span><div className="system-node database-node">PostgreSQL</div>
          </div>
          <div className="change-arrow" aria-hidden="true"><span>PROPOSED CHANGE</span><i>→</i></div>
          <div className="architecture-card proposed-state">
            <span className="eyebrow">PROPOSED STATE</span>
            <div className="system-node">Application</div><span className="connector">↓</span><div className="system-node">API</div><span className="connector">↓</span><div className="system-node database-node database-next">MongoDB</div>
          </div>
          <div className="impact-summary"><span className="impact-indicator" /><div><strong>Review the wider impact</strong><p>Data, connected services, migration, and validation.</p></div></div>
        </div>
        <p className="example-disclaimer">Illustrative only. This is not a live analysis of any repository or system.</p>
      </section>

      <section className="faq-section section-pad" id="faq">
        <div className="faq-heading">
          <p className="eyebrow">FAQ</p>
          <h2>Questions about Y.</h2>
          <p className="section-intro">A few things to know about the product concept and what is planned.</p>
        </div>
        <div className="faq-list">
          {questions.map((item, index) => (
            <article className={`faq-item ${openQuestion === index ? "is-open" : ""}`} key={item.q}>
              <button type="button" aria-expanded={openQuestion === index} onClick={() => setOpenQuestion(openQuestion === index ? null : index)}>
                <span className="faq-number">{String(index + 1).padStart(2, "0")}</span><span>{item.q}</span><span className="faq-icon">{openQuestion === index ? "−" : "+"}</span>
              </button>
              {openQuestion === index && <p>{item.a}</p>}
            </article>
          ))}
        </div>
      </section>

      <section className="closing-section shader-surface" id="get-started">
        <ShaderBackground className="shader-bg-layer closing-shader" />
        <div className="closing-content">
          <p className="eyebrow"><span className="eyebrow-dot" /> THE BIGGER PICTURE, CONNECTED</p>
          <h2>See what a change<br />could touch.</h2>
          <p>Explore the Y concept and follow its development.</p>
          <a className="button button-light" href="https://github.com/monithsurya/samm" target="_blank" rel="noreferrer">Get started <span aria-hidden="true">↗</span></a>
        </div>
        <span className="closing-coordinate" aria-hidden="true">Y / CHANGE INTELLIGENCE</span>
      </section>

      <footer className="site-footer">
        <div className="footer-main">
          <div className="footer-brand-col">
            <a href="#top" className="brand" aria-label="Y home"><Image src="/y-logo.svg" alt="" aria-hidden width={34} height={30} /><span>Y</span></a>
            <p>Understand the relationships behind your organization before changing the systems that keep it running.</p>
          </div>
          <div className="footer-links"><span className="eyebrow">EXPLORE</span><a href="#capabilities">Capabilities</a><a href="#approach">How it works</a><a href="#faq">FAQ</a></div>
          <div className="footer-links"><span className="eyebrow">PROJECT</span><a href="https://github.com/monithsurya/samm" target="_blank" rel="noreferrer">GitHub ↗</a><span>Mnema integration · planned</span><span>Documentation · coming soon</span></div>
        </div>
        <div className="footer-bottom"><span>© {new Date().getFullYear()} Y. Product concept in development.</span><a href="#top">Back to top ↑</a></div>
      </footer>
    </main>
  );
}

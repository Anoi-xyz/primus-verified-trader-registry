import { useRef } from 'react';
import owlBodyImg from '../assets/landing/owl-body.webp';
import owlIrisLeftImg from '../assets/landing/owl-iris-left.webp';
import owlIrisRightImg from '../assets/landing/owl-iris-right.webp';
import primusIconImg from '../assets/landing/primus-icon.png';
import {
  type OwlEyeTarget,
  useDraggablePills,
  useLandingIntro,
  useOwlEyeTracking,
  useRevealObserver,
  useScrollParallaxAndHighlight,
} from '../hooks/useLandingMotion';
import '../styles/tokens.css';
import '../styles/landing.css';

const GITHUB_URL = 'https://github.com/Anoi-xyz/primus-verified-trader-registry';
const PRIMUS_DOCS_URL = 'https://docs.primuslabs.xyz/';
const X_AUTHOR_URL = 'https://x.com/anoi_exe';

const PILL_LABELS = ['Prove', 'Record', 'Gate'] as const;
const PANEL_SPEEDS = [10, 18, 26] as const;

const STORY_PARAGRAPHS = [
  'Everyone shares trading results. Almost no one can prove them. A screenshot can be edited in seconds, and a copied number proves nothing.',
  'The Verified Trader Registry changes that. With Primus zkTLS you prove a condition about your Binance account, like your PnL being above five percent, without sharing your login, your balances or the exact number.',
  'A Sepolia contract checks the proof, records your tier and KYC level, and gives Bronze and above a soulbound badge. It expires after thirty days, so a record always means something recent.',
  'Then any app can ask one question: is this wallet at least Gold? Vaults, signal groups and strategy markets can gate on verified results instead of trust.',
] as const;

const SOLIDITY_GATE_EXAMPLE = `import {ITraderGate} from "./ITraderGate.sol";
import {TraderGated} from "./TraderGated.sol";

contract StrategyVault is TraderGated {
    constructor(address traderGate_) TraderGated(traderGate_) {}

    function openStrategy() external onlyTier(ITraderGate.Tier.Gold) {
        // only wallets with a fresh Gold proof reach this line
    }
}`;

function HighlightParagraph({
  text,
  setRef,
}: {
  text: string;
  setRef: (el: HTMLParagraphElement | null) => void;
}) {
  const words = text.split(' ');
  return (
    <p className="hl" ref={setRef}>
      {words.map((word, index) => (
        <span key={index}>
          {word}
          {index < words.length - 1 ? ' ' : ''}
        </span>
      ))}
    </p>
  );
}

export default function LandingPage() {
  const { introMounted, introFading, navVisible, pillVisible, pillMode, reducedMotion } =
    useLandingIntro();

  const stageRef = useRef<HTMLDivElement | null>(null);
  const pillRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const dotRefs = useRef<(SVGCircleElement | null)[]>([]);
  const polyRef = useRef<SVGPolygonElement | null>(null);

  const panelRefs = useRef<(HTMLDivElement | null)[]>([]);
  const highlightRefs = useRef<(HTMLParagraphElement | null)[]>([]);
  const revealRefs = useRef<(HTMLElement | null)[]>([]);
  const owlTargetsRef = useRef<OwlEyeTarget[]>([
    { container: null, leftIris: null, rightIris: null },
    { container: null, leftIris: null, rightIris: null },
  ]);

  useDraggablePills({
    stageRef,
    pillRefs,
    dotRefs,
    polyRef,
    pillMode,
    reducedMotion,
  });

  useScrollParallaxAndHighlight({
    panelRefs,
    panelSpeeds: PANEL_SPEEDS,
    highlightRefs,
  });

  useRevealObserver(revealRefs);
  useOwlEyeTracking(owlTargetsRef, reducedMotion);

  const setRevealRef = (index: number) => (el: HTMLElement | null) => {
    revealRefs.current[index] = el;
  };

  const setOwlRef = (index: number) => ({
    container: (el: HTMLDivElement | null) => {
      owlTargetsRef.current[index].container = el;
    },
    leftIris: (el: HTMLImageElement | null) => {
      owlTargetsRef.current[index].leftIris = el;
    },
    rightIris: (el: HTMLImageElement | null) => {
      owlTargetsRef.current[index].rightIris = el;
    },
  });

  const heroOwlRefs = setOwlRef(0);
  const badgeOwlRefs = setOwlRef(1);

  return (
    <div className="lp">
      {introMounted && <div className={`lp-intro ${introFading ? 'out' : ''}`} aria-hidden="true" />}

      <nav className={`nav ${navVisible ? 'on' : ''}`} aria-label="Primary">
        <a
          className="logo"
          href="#/"
          onClick={(e) => {
            e.preventDefault();
            window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
          }}
        >
          <img src={primusIconImg} alt="" />
          Verified Trader Registry
        </a>
        <a className="btn" href="#/app">
          Launch app
        </a>
      </nav>

      <header className="hero" id="top">
        <div className="stage" ref={stageRef}>
          <div
            className="pn pa"
            ref={(el) => {
              panelRefs.current[0] = el;
            }}
          >
            <b>Your Binance session</b>
            <span>Stays in your browser</span>
          </div>
          <div
            className="pn pb"
            ref={(el) => {
              panelRefs.current[1] = el;
            }}
          >
            <b>Primus zkTLS attestation</b>
            <span>PnL above the threshold · exact value hidden</span>
          </div>
          <div
            className="pn pc"
            ref={(el) => {
              panelRefs.current[2] = el;
            }}
          >
            <b>Sepolia registry</b>
            <span>Tier recorded · badge minted</span>
          </div>

          <svg className="ln" aria-hidden="true">
            <polygon
              ref={polyRef}
              fill="rgba(255,77,0,.06)"
              stroke="#ff4d00"
              strokeWidth="1.5"
            />
            {[0, 1, 2].map((i) => (
              <circle
                key={i}
                ref={(el) => {
                  dotRefs.current[i] = el;
                }}
                className="dot"
                r="4"
                fill="#ff4d00"
              />
            ))}
          </svg>

          {PILL_LABELS.map((label, i) => (
            <span
              key={label}
              ref={(el) => {
                pillRefs.current[i] = el;
              }}
              className={`pill ${pillVisible[i] ? 'on' : ''}`}
            >
              {label}
            </span>
          ))}

          <div className="peek">
            <div className="owl" ref={heroOwlRefs.container}>
              <img src={owlBodyImg} alt="Primus owl mascot" />
              <img className="ir il" ref={heroOwlRefs.leftIris} src={owlIrisLeftImg} alt="" />
              <img className="ir irr" ref={heroOwlRefs.rightIris} src={owlIrisRightImg} alt="" />
            </div>
          </div>
        </div>
        <p className="hint">Drag the words. Scroll to read.</p>
      </header>

      <main className="read">
        <HighlightParagraph
          text={STORY_PARAGRAPHS[0]}
          setRef={(el) => {
            highlightRefs.current[0] = el;
          }}
        />
        <HighlightParagraph
          text={STORY_PARAGRAPHS[1]}
          setRef={(el) => {
            highlightRefs.current[1] = el;
          }}
        />

        <div className="bw rv" ref={setRevealRef(0)}>
          <div className="owl" ref={badgeOwlRefs.container}>
            <img src={owlBodyImg} alt="Primus owl mascot" />
            <img className="ir il" ref={badgeOwlRefs.leftIris} src={owlIrisLeftImg} alt="" />
            <img className="ir irr" ref={badgeOwlRefs.rightIris} src={owlIrisRightImg} alt="" />
          </div>
          <div className="badge">
            <small>Example badge</small>
            <div className="tier">
              <b>Gold</b>
              <span className="pill2">Soulbound</span>
            </div>
            <div className="kv">
              <span>Proved</span>
              <span>PnL above the Gold threshold</span>
            </div>
            <div className="kv">
              <span>Exact PnL</span>
              <span>Never revealed</span>
            </div>
            <div className="kv">
              <span>KYC level</span>
              <span>INTERMEDIATE</span>
            </div>
            <div className="kv">
              <span>Valid for</span>
              <span>30 days</span>
            </div>
          </div>
        </div>

        <HighlightParagraph
          text={STORY_PARAGRAPHS[2]}
          setRef={(el) => {
            highlightRefs.current[2] = el;
          }}
        />

        <div className="grid rv" ref={setRevealRef(1)}>
          <div className="c">
            <span className="t b">Bronze</span>
            <h3>PnL above 0</h3>
            <p>A positive month.</p>
          </div>
          <div className="c">
            <span className="t s">Silver</span>
            <h3>Above 5%</h3>
            <p>A clear edge.</p>
          </div>
          <div className="c">
            <span className="t go">Gold</span>
            <h3>Above 15%</h3>
            <p>The top tier.</p>
          </div>
        </div>

        <HighlightParagraph
          text={STORY_PARAGRAPHS[3]}
          setRef={(el) => {
            highlightRefs.current[3] = el;
          }}
        />

        <div className="rv" ref={setRevealRef(2)}>
          <pre>
            <code>{SOLIDITY_GATE_EXAMPLE}</code>
          </pre>
        </div>
        <p className="cap">Built on TraderGated and ITraderGate from contracts/.</p>

        <div className="grid rv" ref={setRevealRef(3)}>
          <div className="c">
            <h3>Public on-chain</h3>
            <ul>
              <li>Your wallet and tier</li>
              <li>Your KYC level</li>
              <li>A hash of your Binance account ID</li>
            </ul>
          </div>
          <div className="c">
            <h3>Never revealed</h3>
            <ul>
              <li>Your exact PnL</li>
              <li>Your login and balances</li>
              <li>Your trades and raw user ID</li>
            </ul>
          </div>
        </div>

        <div className="note rv" ref={setRevealRef(4)}>
          <b>Why our own verifier?</b> The official Primus Sepolia verifier still trusts an
          attestor Primus has since rotated out, so we deployed the official verifier contract
          ourselves with the current attestor. The registry can switch back with an owner-only
          setter, and the owner’s powers are listed in the README.
        </div>
      </main>

      <section className="cta">
        <h2>
          Prove what
          <br />
          comes next.
        </h2>
        <div className="row">
          <a className="btn o" href="#/app">
            Launch app
          </a>
          <a className="btn g" href={GITHUB_URL} target="_blank" rel="noreferrer">
            View on GitHub
          </a>
        </div>
      </section>

      <footer>
        <nav aria-label="Footer">
          <a href={GITHUB_URL} target="_blank" rel="noreferrer">
            GitHub
          </a>
          <a href={PRIMUS_DOCS_URL} target="_blank" rel="noreferrer">
            Primus docs
          </a>
          <a href={X_AUTHOR_URL} target="_blank" rel="noreferrer">
            Built by anoi
          </a>
        </nav>
        <img src={primusIconImg} alt="" />
        Powered by Primus zkTLS · Sepolia testnet, no real funds
      </footer>
    </div>
  );
}

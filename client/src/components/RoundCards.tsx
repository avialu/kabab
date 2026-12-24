import {
  ComponentProps,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { CardView } from "./CardView";
import { CardImage, CardThumb } from "./CardImage";
import { Icon, IconSize } from "./ui";
import type { TranslateFunction } from "../i18n";

const MOBILE_QUERY = "(max-width: 768px)"; // same width where modals go full screen

export function isMobileLayout(): boolean {
  return window.matchMedia(MOBILE_QUERY).matches;
}

function useIsMobile(): boolean {
  return useSyncExternalStore((onChange) => {
    const query = window.matchMedia(MOBILE_QUERY);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, isMobileLayout);
}

interface RoundCardsProps extends ComponentProps<typeof CardView> {
  /** "hand" = this player's private cards, "table" = one card from every player */
  kind: "hand" | "table";
  t: TranslateFunction;
}

/**
 * The cards of the current round, always labelled with whose cards they are.
 * Phones get a one-card-at-a-time carousel, larger screens the grid.
 */
export function RoundCards({ kind, ...props }: RoundCardsProps) {
  const isMobile = useIsMobile();
  if (isMobile) return <CardCarousel kind={kind} {...props} />;
  return (
    <div className={`round-cards round-cards-${kind}`}>
      <CardsLabel kind={kind} t={props.t} />
      <CardView {...props} />
    </div>
  );
}

function CardsLabel({
  kind,
  t,
  counter,
}: {
  kind: "hand" | "table";
  t: TranslateFunction;
  counter?: string;
}) {
  return (
    <div className="round-cards-label">
      {kind === "hand" ? (
        <Icon.Cards size={IconSize.small} />
      ) : (
        <Icon.Eye size={IconSize.small} />
      )}
      <strong>{t(`cards.${kind}Title`)}</strong>
      <span className="round-cards-hint">{t(`cards.${kind}Hint`)}</span>
      {counter && (
        <span className="round-cards-counter" dir="ltr">
          {counter}
        </span>
      )}
    </div>
  );
}

/** Swipe between cards; the card on screen is the selected one. */
function CardCarousel({
  kind,
  cards,
  selectedCardId,
  onSelectCard,
  disabled = false,
  lockedCardId,
  myCardId,
  t,
}: RoundCardsProps) {
  const items = cards
    .map((card) => ({ ...card, key: card.id || card.cardId || "" }))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

  const [active, setActive] = useState(() =>
    Math.max(
      0,
      items.findIndex((c) => c.key === (lockedCardId || selectedCardId))
    )
  );
  const [zoomed, setZoomed] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbsRef = useRef<HTMLDivElement>(null);

  const index = Math.min(active, Math.max(0, items.length - 1));
  const activeKey = items[index]?.key ?? null;
  const isMine = kind === "table" && !!myCardId && activeKey === myCardId;

  // Keep the selection equal to the card on screen (own card can't be voted for)
  const wanted = isMine ? null : activeKey;
  useEffect(() => {
    if (!disabled && selectedCardId !== wanted) {
      (onSelectCard as (id: string | null) => void)(wanted);
    }
  }, [disabled, selectedCardId, wanted, onSelectCard]);

  // Measured from the slides themselves, so it works in both RTL and LTR
  const goTo = useCallback((i: number, behavior: ScrollBehavior) => {
    const track = trackRef.current;
    const slide = track?.children[i];
    if (!track || !slide) return;
    // scrollTo, not scrollBy: a relative scroll stops at the next snap point
    track.scrollTo({
      left:
        track.scrollLeft +
        slide.getBoundingClientRect().left -
        track.getBoundingClientRect().left,
      behavior,
    });
  }, []);

  // Start on the chosen card when the modal is reopened
  useEffect(() => {
    if (index > 0) goTo(index, "instant" as ScrollBehavior);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const strip = thumbsRef.current;
    const thumb = strip?.children[index];
    if (!strip || !thumb) return;
    const s = strip.getBoundingClientRect();
    const r = thumb.getBoundingClientRect();
    strip.scrollBy({
      left: r.left + r.width / 2 - (s.left + s.width / 2),
      behavior: "smooth",
    });
  }, [index]);

  const handleScroll = () => {
    const track = trackRef.current;
    if (!track || track.clientWidth === 0) return;
    const i = Math.round(Math.abs(track.scrollLeft) / track.clientWidth);
    if (i !== active) setActive(i);
  };

  return (
    <div
      className={`round-cards round-cards-${kind} card-carousel ${
        zoomed ? "zoomed" : ""
      }`}
    >
      <CardsLabel
        kind={kind}
        t={t}
        counter={`${items.length ? index + 1 : 0} / ${items.length}`}
      />

      <div className="carousel-track" ref={trackRef} onScroll={handleScroll}>
        {items.map((card, i) => (
          <div
            key={card.key}
            className="carousel-slide"
            onClick={() => setZoomed((z) => !z)}
            aria-hidden={i !== index}
          >
            <CardImage
              src={card.imageData}
              alt={t("cards.cardNumber", { number: i + 1 })}
            />
            {card.key === lockedCardId ? (
              <span className="carousel-badge locked">
                <Icon.Checkmark size={IconSize.small} />{" "}
                {t(kind === "hand" ? "cards.submitted" : "cards.yourVote")}
              </span>
            ) : kind === "table" && card.key === myCardId ? (
              <span className="carousel-badge mine">
                {t(disabled ? "cards.yourCard" : "cards.yourCardNoVote")}
              </span>
            ) : null}
          </div>
        ))}
      </div>

      <div className="carousel-thumbs" ref={thumbsRef}>
        {items.map((card, i) => (
          <button
            key={card.key}
            type="button"
            className={`carousel-thumb ${i === index ? "active" : ""} ${
              card.key === lockedCardId ? "locked" : ""
            } ${kind === "table" && card.key === myCardId ? "mine" : ""}`}
            onClick={() => goTo(i, "smooth")}
            aria-label={t("cards.cardNumber", { number: i + 1 })}
            aria-current={i === index}
          >
            <CardThumb src={card.imageData} />
          </button>
        ))}
      </div>
    </div>
  );
}

const INTRO_MS = 2800;
let lastIntro: string | null = null;

export interface TableIntroInfo {
  /** A new key shows the announcement once */
  key: string;
  cardCount: number;
  title: string;
  text: string;
}

/** Whether the announcement should be on screen now; it closes by itself */
export function useTableIntro(intro?: TableIntroInfo) {
  const key = intro?.key ?? null;
  const [closedKey, setClosedKey] = useState(() => lastIntro);
  const visible = key !== null && key !== closedKey;

  const close = useCallback(() => {
    lastIntro = key;
    setClosedKey(key);
  }, [key]);

  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(close, INTRO_MS);
    return () => clearTimeout(timer);
  }, [visible, close]);

  return { visible, close };
}

/**
 * Short announcement between "my hand" and "everyone's cards", so the switch
 * isn't missed. The modal shows it alone: no buttons, no timer. Tap to skip.
 */
export function TableIntro({
  intro,
  onClose,
}: {
  intro: TableIntroInfo;
  onClose: () => void;
}) {
  const shown = Math.min(intro.cardCount, 7);
  return (
    <div className="table-intro" role="status" onClick={onClose}>
      <div className="table-intro-cards" aria-hidden="true">
        {Array.from({ length: shown }, (_, i) => (
          <span
            key={i}
            style={{
              ["--angle" as string]: `${(i - (shown - 1) / 2) * 11}deg`,
              animationDelay: `${i * 90}ms`,
            }}
          />
        ))}
      </div>
      <h2>{intro.title}</h2>
      <p>{intro.text}</p>
    </div>
  );
}

const played = new Set<string>();

/** True the first time a key is shown, so an animation doesn't replay on reopen */
export function usePlayOnce(key: string): boolean {
  const [first] = useState(() => !played.has(key));
  useEffect(() => {
    played.add(key);
  }, [key]);
  return first;
}

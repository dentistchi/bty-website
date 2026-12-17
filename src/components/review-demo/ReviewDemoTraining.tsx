"use client";

import { useId, useState, type FormEvent } from "react";

type Locale = "en" | "ko";
type Answer = "assume" | "confirm" | "later";

const CORRECT_ANSWER: Answer = "confirm";

const COPY = {
  en: {
    title: "Clear shift handoffs",
    summary: "Hand over an unfinished task so the next person knows what to do.",
    open: "Open training",
    review: "Review training",
    back: "Back to Learn",
    lesson: "Name the unfinished task, agree on who will finish it and when, then ask that person to confirm. A handoff is complete when both people understand the next step.",
    example: "“The supply count is unfinished. Can you finish it by 3 PM and let me know when it’s done?”",
    question: "What should you do before leaving an unfinished task with the next shift?",
    options: {
      assume: "Assume the next shift will figure it out.",
      confirm: "Confirm who owns the task and when it is due.",
      later: "Leave a note to discuss it at the next meeting.",
    },
    check: "Check answer",
    retry: "Try again. The next person needs to know who owns the task and when to finish it.",
    completed: "Sample training completed",
    explanation: "Agreeing on an owner and a time makes the next step clear to both shifts.",
  },
  ko: {
    title: "명확한 교대 인수인계",
    summary: "끝내지 못한 일을 다음 담당자가 이어서 할 수 있게 전달합니다.",
    open: "훈련 열기",
    review: "훈련 다시 보기",
    back: "배우기로 돌아가기",
    lesson: "끝내지 못한 일을 구체적으로 말하고, 누가 언제까지 마칠지 함께 정한 뒤 확인을 요청하세요. 두 사람이 다음 할 일을 이해하면 인수인계가 끝납니다.",
    example: "“비품 수량 확인이 아직 끝나지 않았어요. 오후 3시까지 마치고 알려주실 수 있나요?”",
    question: "교대할 때 끝내지 못한 일을 넘기기 전에 무엇을 해야 하나요?",
    options: {
      assume: "다음 근무자가 알아서 파악할 것이라고 생각한다.",
      confirm: "누가 맡고 언제까지 마칠지 함께 확인한다.",
      later: "다음 회의에서 논의하자는 메모만 남긴다.",
    },
    check: "답안 확인",
    retry: "다시 시도해 보세요. 다음 근무자는 담당자와 마감 시간을 알아야 합니다.",
    completed: "샘플 훈련 완료",
    explanation: "담당자와 시간을 함께 정하면 두 근무조 모두 다음 할 일을 분명히 알 수 있습니다.",
  },
};

const ANSWERS: readonly Answer[] = ["assume", "confirm", "later"];

const cardStyle = "rounded-2xl border border-white/10 bg-white/[0.05] p-5";
const buttonStyle =
  "min-h-11 rounded-xl bg-[#C9A66B] px-4 py-2.5 font-semibold text-[#0B1F3A] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C9A66B] disabled:opacity-50";

function TrainingDetail({
  copy,
  completed,
  onBack,
  onComplete,
}: {
  copy: (typeof COPY)[Locale];
  completed: boolean;
  onBack: () => void;
  onComplete: () => void;
}) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [retry, setRetry] = useState(false);
  const headingId = useId();
  const fieldName = useId();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (completed || answer === null) return;
    if (answer === CORRECT_ANSWER) {
      onComplete();
      return;
    }
    setRetry(true);
  }

  return (
    <section aria-labelledby={headingId} className="space-y-4">
      <button type="button" className="min-h-11 text-sm font-semibold text-[#E3C88F]" onClick={onBack}>
        {copy.back}
      </button>
      <div className={cardStyle}>
        <h1 id={headingId} className="text-xl font-semibold text-white">{copy.title}</h1>
        <p className="mt-3 text-sm leading-6 text-white/80">{copy.lesson}</p>
        <blockquote className="mt-4 border-l-2 border-[#C9A66B] pl-3 text-sm leading-6 text-white/85">
          {copy.example}
        </blockquote>
      </div>
      {completed ? (
        <div className={cardStyle} role="status">
          <p className="font-semibold text-[#E3C88F]">{copy.completed}</p>
          <p className="mt-1 text-sm leading-6 text-white/75">{copy.explanation}</p>
        </div>
      ) : (
        <form className={cardStyle} onSubmit={submit}>
          <fieldset>
            <legend className="mb-3 font-semibold text-white">{copy.question}</legend>
            <div className="space-y-2">
              {ANSWERS.map((choice) => (
                <label
                  key={choice}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-white/15 px-3 py-2.5 text-sm leading-5 text-white has-[:checked]:border-[#C9A66B] has-[:checked]:bg-[#C9A66B]/10"
                >
                  <input
                    type="radio"
                    className="h-4 w-4 shrink-0 accent-[#C9A66B]"
                    name={fieldName}
                    value={choice}
                    checked={answer === choice}
                    onChange={() => {
                      setAnswer(choice);
                      setRetry(false);
                    }}
                  />
                  {copy.options[choice]}
                </label>
              ))}
            </div>
          </fieldset>
          {retry ? <p className="mt-3 text-sm text-[#E3C88F]" role="alert">{copy.retry}</p> : null}
          <button type="submit" className={`mt-4 w-full ${buttonStyle}`} disabled={answer === null}>
            {copy.check}
          </button>
        </form>
      )}
    </section>
  );
}

export default function ReviewDemoTraining({
  locale,
  open,
  completed,
  onOpen,
  onBack,
  onComplete,
}: {
  locale: Locale;
  open: boolean;
  completed: boolean;
  onOpen: () => void;
  onBack: () => void;
  onComplete: () => void;
}) {
  const copy = COPY[locale];
  const headingId = useId();

  if (open) return <TrainingDetail copy={copy} completed={completed} onBack={onBack} onComplete={onComplete} />;

  return (
    <section className={cardStyle} aria-labelledby={headingId}>
      <h2 id={headingId} className="text-xl font-semibold text-white">{copy.title}</h2>
      <p className="mt-2 text-sm leading-6 text-white/75">{copy.summary}</p>
      {completed ? <p className="mt-3 text-sm font-semibold text-[#E3C88F]">{copy.completed}</p> : null}
      <button type="button" className={`mt-4 w-full ${buttonStyle}`} onClick={onOpen}>
        {completed ? copy.review : copy.open}
      </button>
    </section>
  );
}

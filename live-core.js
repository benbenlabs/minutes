/* Pure helpers shared by the private worker and review UI. */
(function (root) {
  "use strict";
  const origins = Object.freeze({
    openai: "https://api.openai.com/*",
    gemini: "https://generativelanguage.googleapis.com/*",
  });
  const rates = Object.freeze({ openai: 0.017, gemini: 0.0064 });
  const limit = 100,
    pageSize = 32;
  function termsFor(input) {
    if (!Array.isArray(input)) return [];
    return Array.from(
      new Set(
        input
          .filter(
            (s) =>
              typeof s === "string" &&
              s.trim() &&
              s.length <= 64 &&
              !/[<>\p{Cc}\p{Cf}]/u.test(s),
          )
          .map((s) => s.trim()),
      ),
    ).slice(0, limit);
  }
  const words = (s) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  // Count duplicates individually. A repeated short phrase alone cannot establish identity.
  function score(a, b) {
    const left = words(a),
      right = words(b);
    if (!left.length || !right.length) return 0;
    const counts = new Map();
    for (const word of left) counts.set(word, (counts.get(word) || 0) + 1);
    let n = 0;
    for (const word of right)
      if (counts.get(word) > 0) {
        counts.set(word, counts.get(word) - 1);
        n++;
      }
    return (2 * n) / (left.length + right.length);
  }
  function align(captions, segment) {
    const near = captions
      .slice(-40)
      .filter(
        (t) =>
          !t.sourceTurnId.startsWith("live:") &&
          t.at <= segment.endMs + 3000 &&
          Math.max(t.updatedAt, t.at) >= segment.startMs - 3500,
      );
    const choices = [];
    for (let i = 0; i < near.length; i++) {
      for (let j = i; j < Math.min(i + 3, near.length); j++) {
        const group = near.slice(i, j + 1);
        const text = group.map((t) => t.text).join(" ");
        if (text.length > 36000) continue;
        const overlap = score(segment.text, text);
        if (overlap < 0.42) continue;
        const distance = Math.abs(group[0].at - segment.startMs);
        choices.push({
          group,
          overlap,
          weight: overlap - Math.min(0.1, distance / 60000),
        });
      }
    }
    choices.sort((a, b) => b.weight - a.weight);
    const best = choices[0];
    if (!best) return { ids: [], confidence: "unmatched" };
    const ids = best.group.map((t) => t.id);
    const ambiguous =
      (choices.length > 1 && best.weight - choices[1].weight < 0.075) ||
      best.overlap < 0.64 ||
      words(segment.text).length < 3 ||
      new Set(best.group.map((t) => t.speakerId)).size !== 1;
    return {
      ids,
      confidence: ambiguous
        ? "uncertain"
        : ids.length === 1
          ? "aligned"
          : "multiple",
    };
  }
  // Local evidence cues shared by live assistance and End review. No project
  // vocabulary is needed to notice an abbreviation or a change of wording.
  const acronym =
    /(?<![\p{L}\p{M}\p{N}_])(?:\p{Lu}{2,}\d*|\p{Lu}(?:\d+|[/&])\p{Lu})(?:[/&-][\p{Lu}\d]+)*s?(?![\p{L}\p{M}\p{N}_])/u;
  const negation =
    /\b(?:no|not|never|cannot|won['’]t|(?:haven|hasn|hadn|weren|wasn|didn|doesn|mustn|can|don|couldn|wouldn|shouldn|isn|aren|needn)['’]t|reject(?:ed)?|declin(?:e|ed)|denied|withdrawn|revoked|vetoed|rescinded|cancel(?:l?ed)?|(?:decided|voted|agreed) against)\b/i;
  const conditional =
    /\b(?:propos\w*|suggest\w*|if|consider\w*|maybe|may|might|could|should|would|tentative\w*|pending|subject to|assuming|unless|perhaps|possibly|probably|likely|almost|unsure|unclear|uncertain|whether|hop(?:es?|ing)|expect(?:s|ed|ing)?|speculat\w*|rumou?r\w*|forecast\w*|predict\w*)\b/i;
  const unsettled =
    /\b(?:undecided|still open|on hold|unknown|under review|under discussion|postponed|deferred|reversed|superseded|reopened|disputed|contested|in dispute|provisional|awaiting|up in the air)\b/i;
  const question =
    /[?？؟]|\b(?:open question|unresolved|to be confirmed|do we know)\b/i;

  // Quote both day orders. Never assign a year, locale, time zone or due date.
  // "15 may attend" is still conditional, even with a number before "may".
  const month =
    /jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?/
      .source;
  const day = /(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?/.source;
  const mayAfterDay =
    /may(?=\s*(?:$|\p{P}|\d|(?:at|by|from|until|and|or|for|on|in|is|was|will|if|but|to|through|with|instead|after|before|when|as|unless|without)\b))/u
      .source;
  const namedDate = new RegExp(
    `(?:(?:${month}|may)\\.?\\s+${day}|${day}\\s+(?:${month}|${mayAfterDay}))` +
      "(?:\\.?,?\\s+\\d{4})?",
    "iu",
  );
  const dateCue = new RegExp(
    "\\b(?:" +
      namedDate.source +
      "|(?:last|next|this)\\s+(?:week|month|year)" +
      "|(?:(?:last|next|this)\\s+)?(?:mon|tues|wednes|thurs|fri|satur|sun)day" +
      "|today|tomorrow|yesterday|due|deadlines?" +
      "|\\d{1,4}[-/]\\d{1,2}(?:[-/]\\d{1,4})?" +
      "|(?:in|within|after)\\s+(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten)\\s+(?:(?:business|working|calendar)\\s+)?(?:days?|weeks?|months?|hours?))\\b",
    "iu",
  );
  const dates = new RegExp(dateCue.source, "giu");
  function hasAcronym(text) {
    return acronym.test(text) && acronym.test(text.replace(dates, " "));
  }
  function isConditional(text) {
    // Remove only a matched calendar expression, never another modal in
    // the same sentence. Use the original text for all displayed excerpts.
    return conditional.test(
      /\bmay\b/i.test(text) ? text.replace(dates, " ") : text,
    );
  }
  function dateKey(token) {
    if (!namedDate.test(token)) return token.toLowerCase().replace(/\s+/g, " ");
    const name = token
      .match(/[a-z]{3,}/iu)[0]
      .slice(0, 3)
      .toLowerCase();
    const [number, year = ""] = token.match(/\d+/g);
    return [name, Number(number), year].join("/");
  }

  // Keep measurements together, including the unit and any sign. Match unit
  // symbols case-insensitively but compare their original case (Mb vs MB).
  const currency = /usd|eur|gbp|cad|aud|jpy|inr|cny|chf|nzd|mxn|brl/.source;
  const families = {
    currency: currency + "|\\p{Sc}|dollars?|euros?|pounds sterling|yen|rupees?",
    concentration: /(?:m|µ|μ|u|n)?g\/(?:l|kg)|ppm|ppb|ppt/.source,
    rate: /mph|km\/h|m\/s|[kmgt]?bps/.source,
    area: /acres?|ac|hectares?|ha|(?:k?m|cm|ft)[²2]/.source,
    distance:
      /miles?|ft|feet|foot|inch(?:es)?|(?:kilo|centi|milli)?met(?:er|re)s?|[cmk]?m/
        .source,
    mass: /(?:k|m|µ|μ|u|n)?g|(?:kilo|milli|micro)?grams?|lbs?|pounds?|ounces?|oz|tonnes?/
      .source,
    volume: /m?l|(?:milli)?lit(?:er|re)s?|gallons?/.source,
    storage: /[kmgt]i?b|(?:kilo|mega|giga|tera)?bytes?/.source,
    ratio: /%|％|٪|percent(?:age points?)?/.source,
    duration:
      /ms|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?|weeks?|months?|years?/
        .source,
    temperature: /°\s*[cf]|degrees?(?:\s+(?:celsius|fahrenheit))?/.source,
    power: /[kmgt]?wh?|(?:kilo|mega)?watts?/.source,
  };
  const unit =
    "(?:" + Object.values(families).join("|") + ")(?![\\p{L}\\p{M}\\p{N}_])";
  const amount = /\p{Nd}+(?:[.,٫٬]\p{Nd}+)*/u.source;
  const sign = /(?:[<>≤≥±+−-]=?\s*)?/.source;
  const money = "(?:\\p{Sc}|\\b(?:" + currency + ")\\b)";
  const scale = /\s*(?:thousand|million|billion|trillion)\b/.source;
  const measurement = new RegExp(
    `${sign}(?:${money}\\s*${sign}${amount}(?:[kmb]\\b|${scale})?` +
      `|(?<![\\p{L}\\p{N}_])${amount}(?:\\s*${unit}|${scale})` +
      "|\\b\\d+(?:[.,:/-]\\d+)+)",
    "iu",
  );
  const unitTests = Object.entries(families).map(([family, pattern]) => ({
    family,
    suffix: new RegExp("(?:\\p{Nd}|\\s)(?:" + pattern + ")$", "iu"),
  }));
  const monetary = new RegExp(money, "iu");
  function unitFamily(value) {
    if (monetary.test(value)) return "currency";
    return unitTests.find(({ suffix }) => suffix.test(value))?.family || "";
  }
  const claims = new RegExp(
    [
      dateCue.source,
      measurement.source,
      negation.source,
      /\b(?:must|shall)\b|§\s*[\w.()-]+/.source,
      sign + amount,
    ].join("|"),
    "giu",
  );
  function signals(text) {
    return Array.from(text.matchAll(claims), ([token]) =>
      dateCue.test(token) ? dateKey(token) : token.replace(/\s+/g, ""),
    );
  }
  const criticalWords = new RegExp(
    "\\b(?:without|may|will|before|after|by|above|below|under|over|until)\\b|n['’]t|['’]ll|[%µμ]|\\/[a-z]+|(?<![\\p{L}\\p{M}])" +
      unit,
    "giu",
  );
  const acronyms = new RegExp(acronym.source, "gu");
  // Capitalized words inside a sentence and names before common commitment
  // verbs deserve a check. Sentence-initial capitalization alone is weak.
  const capitalized =
    /(?<![\p{L}\p{M}\p{N}_])\p{Lu}[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*(?![\p{L}\p{M}\p{N}_])/gu;
  function possibleNames(text) {
    const names = [];
    for (const { 0: word, index } of text.matchAll(capitalized)) {
      let prior = index - 1;
      while (prior >= 0 && /\s/.test(text[prior])) prior--;
      const next = text.slice(index + word.length, index + word.length + 32);
      if (
        (prior >= 0 && !/[.!?？؟]/u.test(text[prior])) ||
        /^\s+\p{Lu}/u.test(next) ||
        /^\s+(?:will|has|agreed|approved|decided|said|sent|committed)\b/i.test(
          next,
        )
      )
        names.push(word);
    }
    return names;
  }
  function critical(text) {
    const rest = text.replace(dates, " ");
    return JSON.stringify([
      signals(text),
      rest.match(criticalWords),
      rest.match(acronyms),
      possibleNames(rest),
    ]);
  }
  function sensitiveChange(a, b) {
    return critical(a) !== critical(b);
  }
  function warning(a, b) {
    if (a === b) return "";
    return sensitiveChange(a, b)
      ? "Check names, dates, values, units, terminology or commitments"
      : "Review wording, names and references";
  }
  const review = Object.freeze({
    hasAcronym,
    negation,
    conditional,
    isConditional,
    unsettled,
    question,
    dateCue,
    dateKey,
    measurement,
    unitFamily,
    signals,
    sensitiveChange,
  });
  // Store integer millionths of a dollar. Each half-minute is reserved before
  // transmission, so a crash cannot refund or replay an already authorized slice.
  function ledger(value, now = Date.now()) {
    const month = new Date(now).toISOString().slice(0, 7);
    const data = value
      ? structuredClone(value)
      : {
          month,
          total: 0,
          meetingLimit: 2000000,
          monthLimit: 20000000,
          meetings: {},
          history: [],
        };
    if (data.month !== month) {
      data.month = month;
      data.total = 0;
    }
    return data;
  }
  function reserve(data, id, service, usd, now = Date.now()) {
    const cost = Math.ceil(usd * 1e6);
    if (!Number.isSafeInteger(cost) || cost <= 0)
      throw new Error("Invalid cost estimate.");
    const key = "s-" + id;
    const used = data.meetings[key] || 0;
    if (used + cost > data.meetingLimit || data.total + cost > data.monthLimit)
      throw new Error("Spending limit reached. No further sending is allowed.");
    data.meetings[key] = used + cost;
    data.total += cost;
    const item = data.history[0];
    if (
      item?.id === id &&
      item.service === service &&
      item.month === data.month
    ) {
      item.cost += cost;
      item.at = now;
    } else
      data.history.unshift({ id, service, month: data.month, cost, at: now });
    data.history.length = Math.min(100, data.history.length);
    return {
      used: used + cost,
      total: data.total,
      warning:
        used + cost >= 0.8 * data.meetingLimit ||
        data.total >= 0.8 * data.monthLimit,
    };
  }
  root.MinutesLiveCore = Object.freeze({
    origins,
    rates,
    pageSize,
    termsFor,
    align,
    review,
    warning,
    reserve,
    ledger,
  });
})(/** @type {any} */ (globalThis));

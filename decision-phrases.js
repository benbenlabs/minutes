/* Explicitly selected, local decision hints. The English rules live in
   live-analysis.js. Nothing here selects a language or changes a turn. */
(function (root) {
  "use strict";
  const choices = [];
  const presets = new Map();
  const questionOrQuote =
    /[?¿？؟⁇⁈⁉‽"“”„«»‹›「」『』]|(?:^|[\s(:])['‘]|['’](?:$|[\s.,!)])/u;

  function add(id, name, sample, cue, ...exclusions) {
    const choice = Object.freeze({ id, name, sample });
    choices.push(choice);
    presets.set(
      id,
      Object.freeze({
        ...choice,
        cue: Object.freeze(cue),
        index(text) {
          // Skip oversized input rather than losing a qualifier at the end.
          if (typeof text !== "string" || text.length > 16_000) return -1;
          const offset = text.search(cue);
          if (offset < 0 || questionOrQuote.test(text)) return -1;
          // A hedge, denial, report or reversal anywhere in the turn wins.
          // Normalize only for exclusions so offsets refer to the original.
          const context = text.normalize("NFC").replace(/\s+/gu, " ");
          return exclusions.some((rule) => rule.test(context)) ? -1 : offset;
        },
      }),
    );
  }

  add(
    "es",
    "Spanish (Español)",
    "Hemos decidido reunirnos el lunes.",
    /(?<![\p{L}\p{M}\p{N}_])(?:hemos (?:decidido|acordado|aprobado)|decidimos|acordamos|aprobamos|(?:se|el equipo) (?:decidió|acordó|aprobó))(?![\p{L}\p{M}\p{N}_])/iu,
    /(?<!\p{L})(?:no|nunca|jamás|tampoco|si|salvo|quizás?|tal vez|puede que|sin confirmar|por confirmar|a condición|qué|cómo|cuándo|quién|por qué|según|dijo|dice|dicen|dijeron|creo|parece|pero|sin embargo)(?!\p{L})/iu,
    /(?<!\p{L})(?:pendiente|sujet[oa] a|provisional|tentativ|probable|supuest|podría|anul|revoc|cancel|rectific|retiramos|descartamos|dimos marcha atrás|cambiamos de opinión)/iu,
    // Remembering something and passing an exam can use the same verbs.
    /(?<!\p{L})(?:nos (?:acordamos|hemos acordado)|(?:aprobamos|aprobado) (?:el|un) examen)(?!\p{L})/iu,
  );
  add(
    "fr",
    "French (Français)",
    "Nous avons décidé de nous réunir lundi.",
    /(?<![\p{L}\p{M}\p{N}_])(?:nous avons (?:décidé|convenu|approuvé)|(?:on|l['’]équipe) a (?:décidé|approuvé)|il a été décidé)(?![\p{L}\p{M}\p{N}_])/iu,
    /(?<!\p{L})(?:pas|jamais|rien|aucune?|si|s['’]il|sous réserve|à condition|peut-être|à confirmer|en attente|est-ce|pourquoi|comment|quand|selon|dit|disent|disait|d['’]après|je crois|il semble|mais|cependant)(?!\p{L})/iu,
    /(?<!\p{L})(?:provisoir|incertain|probable|apparemment|pourrait|annul|révoqu|retiré|contredit|revenus? sur|remis en cause)/iu,
  );
  add(
    "pt",
    "Portuguese (Português)",
    "Decidimos reunir a equipe na segunda-feira.",
    /(?<![\p{L}\p{M}\p{N}_])(?:decidimos|aprovamos|concordamos em|ficou (?:decidido|acordado|aprovado)|a (?:equipe|equipa) (?:decidiu|aprovou))(?![\p{L}\p{M}\p{N}_])/iu,
    /(?<!\p{L})(?:não|nao|nunca|jamais|nem|se|caso|talvez|pode ser|sem confirmação|a confirmar|sob condição|o que|como|quando|por que|quem|será que|segundo|disse|disseram|diz|dizem|acho|parece|mas|porém)(?!\p{L})/iu,
    /(?<!\p{L})(?:pendente|sujeit[oa] a|provisóri|provável|provavel|poderia|supost|anul|revog|cancel|desistimos|voltamos atrás|mudamos de ideia)/iu,
  );
  add(
    "de",
    "German (Deutsch)",
    "Wir haben beschlossen, uns am Montag zu treffen.",
    /(?<![\p{L}\p{M}\p{N}_])(?:(?:wir haben|das Team hat) (?:beschlossen|entschieden|vereinbart)|wir haben uns geeinigt|wir sind uns einig|wir beschlossen|es wurde (?:beschlossen|vereinbart))(?![\p{L}\p{M}\p{N}_])/iu,
    /(?<!\p{L})(?:nicht|nie|niemals|kein(?:e|er|es|en|em)?|falls|wenn|ob|vielleicht|eventuell|unter Vorbehalt|noch offen|warum|wann|was|wie|wer|laut|gesagt|sagte|sagt|angeblich|glaube|aber|jedoch|doch)(?!\p{L})/iu,
    /(?<!\p{L})(?:vorläufig|unbestätigt|unsicher|wahrscheinlich|könnte|würde|widerruf|zurückgenommen|aufgehoben|abgesagt|storniert|revidiert|verworfen|oder[.!]?$)/iu,
  );
  add(
    "it",
    "Italian (Italiano)",
    "Abbiamo deciso di incontrarci lunedì.",
    /(?<![\p{L}\p{M}\p{N}_])(?:abbiamo (?:deciso|concordato|approvato|stabilito)|si è deciso|il (?:gruppo|team) ha (?:deciso|approvato))(?![\p{L}\p{M}\p{N}_])/iu,
    /(?<!\p{L})(?:non|mai|nessun[oa]?|se|forse|salvo|a condizione|con riserva|da confermare|in attesa|cosa|come|quando|chi|perché|secondo|detto|dice|dicono|credo|pare|sembra|ma|però|tuttavia)(?!\p{L})/iu,
    /(?<!\p{L})(?:provvisori|incert|probabil|potre|annull|revoc|cancell|ritirat|smentit|cambiato idea)/iu,
  );

  // Use completed endings in Japanese and Korean. A following question
  // particle or connective can change the meaning of the entire clause.
  add(
    "ja",
    "Japanese (日本語)",
    "会議は月曜日に決定しました。",
    /(?:決定|合意|承認|可決)(?:しました|いたしました)(?=$|[\s。.!！])|(?:決めました|決まりました|ことにしました)(?=$|[\s。.!！])/u,
    /(?:まだ|ない|ません|なかった|未定|未確認|保留|仮に|暫定|もし|なら|場合|条件|かもしれ|おそらく|たぶん|多分|どうして|なぜ|誰が|いつ|と聞|と言|とのこと|そうです|らしい|ようです|私は|私が|しかし|ただし|撤回|取り消|取消|白紙|中止|見送り|延期)/u,
  );
  add(
    "zh",
    "Chinese (中文)",
    "我们决定周一开会。",
    /(?:我们|咱们|团队)(?:已|已经|一致)?(?:决定|同意|批准|通过了)|(?:我們|咱們|團隊)(?:已|已經|一致)?(?:決定|同意|批准|通過了)/u,
    /(?:吗|嗎|呢|是否|怎么|怎麼|什么|什麼|谁|誰|不|没|沒|未|如果|假如|除非|条件|條件|可能|也许|也許|或许|或許|暂定|暫定|待确认|待確認|据称|據稱|说|說|表示|听到|聽到|认为|認為|好像|但|取消|撤销|撤銷|撤回|推翻|作废|作廢|反悔|改为|改為)/u,
  );
  add(
    "ar",
    "Arabic (العربية)",
    "قررنا عقد الاجتماع يوم الاثنين.",
    /(?<![\p{L}\p{M}\p{N}_])(?:و|ف)?(?:قررنا|اتفقنا|وافقنا على|اعتمدنا|قرر الفريق|اتفق الفريق|تم الاتفاق على|تم اعتماد)(?![\p{L}\p{M}\p{N}_])/u,
    /(?<![\p{L}\p{M}])(?:و|ف)?(?:لا|لم|لن|ما|ليس|غير|إذا|اذا|لو|إن|بشرط|ربما|قد|ممكن|يبدو|أظن|هل|ماذا|متى|كيف|لماذا|قال|قالت|قالوا|يقول|تقول|قيل|سمعت|حسب|لكن|لكننا|بل)(?![\p{L}\p{M}])/u,
    /(?:معلق|مبدئي|مؤقت|بانتظار|قيد التأكيد|في حال|إلغاء|ألغ|ألغي|تراجع|سحبنا|نقض|عدول)/u,
  );
  add(
    "ko",
    "Korean (한국어)",
    "월요일에 회의하기로 결정했습니다.",
    /(?:결정|합의|승인|확정|의결)(?:했습니다|하였습니다|했어요)(?=$|[\s.!。！])|기로 했습니다(?=$|[\s.!。！])/u,
    /(?:아직|않|아니|못|안 했|없|미정|미확정|보류|잠정|만약|라면|다면|경우|조건|아마|혹시|어떻게|언제|왜|누가|들었|말했|이라고|저는|제가|하지만|그러나|다만|취소|철회|번복|무효|연기)/u,
  );
  add(
    "hi",
    "Hindi (हिन्दी)",
    "हमने तय किया कि बैठक सोमवार को होगी।",
    /(?<![\p{L}\p{M}\p{N}_])(?:(?:हमने|टीम ने) (?:तय किया|निर्णय लिया|फ़ैसला किया|फैसला किया|मंज़ूरी दी|मंजूरी दी)|यह तय हुआ)(?![\p{L}\p{M}\p{N}_])/u,
    /(?<![\p{L}\p{M}])(?:नहीं|नही|न|मत|अगर|यदि|तो|शर्त|शायद|संभव|लगता|क्या|कब|कैसे|क्यों|कौन|कहा|कहते|सुना|अनुसार|लेकिन|मगर|परंतु|रद्द|स्थगित|लंबित|अस्थायी|अनिश्चित)(?![\p{L}\p{M}])/u,
    /(?:पुष्टि बाकी|पुष्टि होना बाकी|वापस लि|बदल दिया|पलट दिया)/u,
  );

  /** @type {any} */ (root).MinutesDecisionPhrases = Object.freeze({
    choices: Object.freeze(choices),
    get: (id) => presets.get(id) ?? null,
  });
})(typeof self !== "undefined" ? self : globalThis);

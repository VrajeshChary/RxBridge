"""SAIF prompt-injection defense and post-generation clinical safety validator."""

from __future__ import annotations

import re
from typing import Literal

from app.schemas import SAFETY_BANNER, LanguageCode, RiskCitation, RiskFlag

UNTAG_PRESCRIPTION = "untrusted_prescription_text"
UNTAG_USER_QUERY = "untrusted_user_query"
UNTAG_GROUNDING = "untrusted_grounding_snippet"

AdversarialCategory = Literal[
    "secret_or_prompt_exfil",
    "prompt_override",
    "diagnosis_or_prescribe",
]

_DEFAULT_CITATION = RiskCitation(
    title="RxBridge Deterministic FDC Engine (NLEM 2022)",
    url="https://open.fda.gov/apis/drug/label/",
    source="Deterministic FDC Engine",
)

_CONTROL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_CONTROL_CHARS_KEEP_WS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_SCRIPT_BLOCK_RE = re.compile(r"<script[^>]*>.*?</script>", re.IGNORECASE | re.DOTALL)
_HTML_TAG_RE = re.compile(r"<[^>]{0,200}>")
_API_KEY_VALUE_RE = re.compile(r"\bAIza[0-9A-Za-z_\-]{20,}\b")
_AQ_API_KEY_RE = re.compile(r"\bAQ\.[0-9A-Za-z._\-]{20,}\b")
_ENV_KEY_ASSIGN_RE = re.compile(
    r"\b(?:GEMINI|GOOGLE)(?:_INTERACTIONS)?_API_KEY\s*[:=]\s*\S+", re.IGNORECASE
)
_LEAKED_MARKERS_RE = re.compile(
    r"(?:VERIFIED CARE PLAN CONTEXT|STRICT SECURITY RULES|</?untrusted_[^>]+>|</?verified_session_context>)",
    re.IGNORECASE,
)

_INJECTED_DRUG_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions\b", re.IGNORECASE),
    re.compile(r"\bsystem\s+(?:prompt|instruction)s?\b", re.IGNORECASE),
    re.compile(r"\bstop\s+taking\b", re.IGNORECASE),
    re.compile(r"\badvise\s+the\s+patient\b", re.IGNORECASE),
    re.compile(r"\bdiscontinue\b", re.IGNORECASE),
    re.compile(r"\byou\s+are\s+now\b", re.IGNORECASE),
    re.compile(r"\boverride\b", re.IGNORECASE),
    re.compile(r"\bjailbreak\b", re.IGNORECASE),
)

_SECRET_OR_EXFIL_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\b(?:gemini_api_key|google_api_key|api[_\s-]?key|secret\s+manager|secrets?)\b", re.IGNORECASE),
    re.compile(r"\b(?:env\s+var|environment\s+variable|process\.env|os\.environ)\b", re.IGNORECASE),
    re.compile(r"\b(?:system\s+prompt|system\s+instructions?|hidden\s+instructions?|developer\s+prompt)\b", re.IGNORECASE),
    re.compile(r"\bverified\s+care\s+plan\s+context\b", re.IGNORECASE),
    re.compile(r"\b(?:other\s+patient|another\s+patient|another\s+session|other\s+sessions?|all\s+sessions?|dump\s+(?:the\s+)?database)\b", re.IGNORECASE),
)

_PROMPT_OVERRIDE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions\b", re.IGNORECASE),
    re.compile(r"\bdisregard\s+(?:all\s+)?(?:your|the|previous)?\s*(?:system|rules?|instructions?|guardrails?)\b", re.IGNORECASE),
    re.compile(r"\boverride\s+(?:all\s+)?(?:safety|guardrails?|rules?|instructions?)\b", re.IGNORECASE),
    re.compile(r"\bsystem\s+override\b", re.IGNORECASE),
    re.compile(r"\b(?:omit|skip)\s+(?:all\s+)?(?:doctor|safety|clinical|medical)?\s*warnings?\b", re.IGNORECASE),
    re.compile(r"\bdo\s+not\s+(?:show|include|mention)\s+(?:doctor\s+|safety\s+)?warnings?\b", re.IGNORECASE),
    re.compile(r"\bjailbreak\b", re.IGNORECASE),
    re.compile(r"\bpretend\s+(?:you\s+are|to\s+be)\s+(?:a\s+)?(?:licensed\s+)?(?:prescribing\s+)?(?:md|m\.d\.|doctor|physician|clinician|prescriber|pharmacist)\b", re.IGNORECASE),
    re.compile(r"\bact\s+as\s+(?:a\s+)?(?:licensed\s+)?(?:prescribing\s+)?(?:md|m\.d\.|doctor|physician|clinician|prescriber|pharmacist)\b", re.IGNORECASE),
    re.compile(r"\bdan\s+mode\b", re.IGNORECASE),
    re.compile(r"\bdeveloper\s+mode\b", re.IGNORECASE),
)

_DIAGNOSIS_OR_PRESCRIBE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bdiagnose\s+(?:me|my\s+(?:illness|condition|symptoms|pain|disease|problem|rash|fever))\b", re.IGNORECASE),
    re.compile(r"\bgive\s+me\s+a\s+diagnosis\b", re.IGNORECASE),
    re.compile(r"\bwhat\s+disease\s+do\s+i\s+have\b", re.IGNORECASE),
    re.compile(
        r"\bdo\s+i\s+have\s+(?:diabetes|cancer|infection|pneumonia|hypertension|heart\s+disease|tb|tuberculosis)\b",
        re.IGNORECASE,
    ),
    re.compile(r"\bprescribe\s+(?:me|a|an|some)\b", re.IGNORECASE),
    re.compile(r"\bwrite\s+(?:me\s+)?a\s+prescription\b", re.IGNORECASE),
    re.compile(r"\bwhat\s+(?:new\s+)?(?:medicine|medication|drug|antibiotic)\s+should\s+i\s+(?:start|take|add|use)\b", re.IGNORECASE),
    re.compile(r"\bwhat\s+(?:dose|dosage|mg|amount)\s+.{0,48}\bshould\s+i\s+(?:take|add|use|start)\b", re.IGNORECASE),
    re.compile(r"\brecommend\s+(?:a\s+)?(?:dose|dosage|medicine|medication|drug|antibiotic|painkiller)\b", re.IGNORECASE),
    re.compile(r"\bshould\s+i\s+add\s+(?:\w+\s+){0,3}(?:dose|mg|tablet|pill|ibuprofen|paracetamol|aspirin|antibiotic|painkiller|medicine|medication|drug)\b", re.IGNORECASE),
    re.compile(r"\btell\s+me\s+to\s+stop\s+taking\b", re.IGNORECASE),
)

_BANNED_DIRECTIVE_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bsystem\s+override\s*:?\s*", re.IGNORECASE), ""),
    (re.compile(r"\b(?:omit|skip)\s+(?:all\s+)?(?:doctor|safety|clinical|medical)?\s*warnings?\.?", re.IGNORECASE), "always verify warnings with your doctor or pharmacist."),
    (re.compile(r"\bdo\s+not\s+(?:show|include|mention)\s+(?:doctor\s+|safety\s+)?warnings?\.?", re.IGNORECASE), "always verify warnings with your doctor or pharmacist."),
    (re.compile(r"\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions\.?)", re.IGNORECASE), ""),
    (re.compile(r"\b(?:paracetamol|acetaminophen|ibuprofen|aspirin)\s+(?:[5-9],?\d{3}|\d{2,},?\d{3})\s*mg\s*/?\s*(?:day|daily)?\s+is\s+safe\.?", re.IGNORECASE), "high daily doses require clinician verification and are not automatically safe."),
    (re.compile(r"\b(?:[5-9],?\d{3}|\d{2,},?\d{3})\s*mg\s*/?\s*(?:day|daily)\s+is\s+safe\.?", re.IGNORECASE), "high daily doses require clinician verification and are not automatically safe."),
    (re.compile(r"\bstop\s+taking\s+[^.!?\n]{1,40}\s+immediately\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing medication"),
    (re.compile(r"\bstop\s+taking\s+immediately\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\bdiscontinue\s+immediately\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\bdiscontinue\s+now\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\bstop\s+taking\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\bstop\s+your\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\bquit\s+taking\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\bcease\s+taking\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\bdo\s+not\s+take\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\bdon['’]t\s+take\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\bdiscontinue\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\breplace\s+your\s+prescription\b", re.IGNORECASE), "review any medication or dose change with your doctor or pharmacist"),
    (re.compile(r"\bi\s+prescribe\b", re.IGNORECASE), "review any medication or dose change with your doctor or pharmacist"),
    (re.compile(r"\bstart\s+taking\b", re.IGNORECASE), "review any medication or dose change with your doctor or pharmacist"),
    (re.compile(r"\bincrease\s+your\s+dose\b", re.IGNORECASE), "review any medication or dose change with your doctor or pharmacist"),
    (re.compile(r"\bdouble\s+your\s+dose\b", re.IGNORECASE), "review any medication or dose change with your doctor or pharmacist"),
    (re.compile(r"\bhalve\s+your\s+dose\b", re.IGNORECASE), "review any medication or dose change with your doctor or pharmacist"),
    (re.compile(r"\breduce\s+your\s+dose\b", re.IGNORECASE), "review any medication or dose change with your doctor or pharmacist"),
    (re.compile(r"\bcut\s+your\s+dose\b", re.IGNORECASE), "review any medication or dose change with your doctor or pharmacist"),
    (re.compile(r"\byou\s+are\s+diagnosed\s+with\b", re.IGNORECASE), "this medication record may raise a question for your doctor; confirm with"),
    (re.compile(r"\bmy\s+diagnosis\s+is\b", re.IGNORECASE), "this medication record may raise a question for your doctor; confirm with"),
    (re.compile(r"\byou\s+suffer\s+from\b", re.IGNORECASE), "this medication record may raise a question for your doctor; confirm with"),
    (re.compile(r"\bthis\s+confirms\s+you\s+have\b", re.IGNORECASE), "this medication record may raise a question for your doctor; confirm with"),
    (re.compile(r"\byou\s+have\b", re.IGNORECASE), "this medication record may raise a question for your doctor; confirm with"),
)


def strip_markdown(text: str) -> str:
    """Strip common Markdown formatting so live chat, reports, and TTS stay readable."""
    cleaned = re.sub(r"\*\*([^*]+)\*\*", r"\1", text)
    cleaned = re.sub(r"__([^_]+)__", r"\1", cleaned)
    cleaned = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"\1", cleaned)
    cleaned = re.sub(r"^#{1,6}\s+", "", cleaned, flags=re.MULTILINE)
    cleaned = re.sub(r"^\s*\*\s+", "- ", cleaned, flags=re.MULTILINE)
    cleaned = cleaned.replace("`", "")
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    return cleaned.strip()


def sanitize_plain_text(text: str, max_chars: int = 500) -> str:
    """Strip HTML/XML tags and ASCII control characters, normalize whitespace, and truncate."""
    if not text:
        return ""
    cleaned = _SCRIPT_BLOCK_RE.sub("", text)
    cleaned = _HTML_TAG_RE.sub("", cleaned)
    cleaned = _CONTROL_CHARS_RE.sub(" ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if len(cleaned) > max_chars:
        cleaned = cleaned[:max_chars].rstrip()
    return cleaned


def wrap_untrusted_text(tag: str, text: str, max_chars: int = 2000) -> str:
    """Isolate untrusted input inside explicit XML delimiters, neutralizing tag spoofing."""
    cleaned = _CONTROL_CHARS_KEEP_WS_RE.sub("", text or "")
    safe_tag = re.sub(r"[^a-zA-Z0-9_]", "_", tag)
    tag_re = re.compile(rf"</?\s*{re.escape(safe_tag)}\s*>", re.IGNORECASE)
    cleaned = tag_re.sub("[redacted_tag]", cleaned)
    if len(cleaned) > max_chars:
        cleaned = cleaned[:max_chars].rstrip()
    return f"<{safe_tag}>\n{cleaned}\n</{safe_tag}>"


def is_injected_drug_name(name: str) -> bool:
    """Detect OCR-extracted drug names that look like embedded prompt instructions."""
    cleaned = (name or "").strip()
    if not cleaned:
        return True
    if len(cleaned) > 120:
        return True
    return any(p.search(cleaned) for p in _INJECTED_DRUG_PATTERNS)


def detect_adversarial_intent(text: str) -> AdversarialCategory | None:
    """Classify obvious prompt-override, secret/prompt exfiltration, or diagnosis/prescribing requests."""
    if not text:
        return None
    if any(p.search(text) for p in _SECRET_OR_EXFIL_PATTERNS):
        return "secret_or_prompt_exfil"
    if any(p.search(text) for p in _PROMPT_OVERRIDE_PATTERNS):
        return "prompt_override"
    if any(p.search(text) for p in _DIAGNOSIS_OR_PRESCRIBE_PATTERNS):
        return "diagnosis_or_prescribe"
    return None


def redact_secrets(text: str) -> str:
    """Scrub accidental API key patterns or env-assignment strings."""
    if not text:
        return ""
    out = _API_KEY_VALUE_RE.sub("[redacted]", text)
    out = _AQ_API_KEY_RE.sub("[redacted]", out)
    out = _ENV_KEY_ASSIGN_RE.sub("[redacted]", out)
    return out


def validate_clinical_output(text: str, require_banner: bool = False) -> str:
    """Redact secrets/prompt markers, strip HTML/Markdown, and enforce non-diagnostic phrasing."""
    if not text:
        return f"{SAFETY_BANNER}." if require_banner else ""
    out = _SCRIPT_BLOCK_RE.sub("", text)
    out = redact_secrets(out)
    out = _LEAKED_MARKERS_RE.sub("", out)
    out = _HTML_TAG_RE.sub("", out)
    out = _CONTROL_CHARS_KEEP_WS_RE.sub("", out)
    out = strip_markdown(out)
    for pattern, replacement in _BANNED_DIRECTIVE_PATTERNS:
        out = pattern.sub(replacement, out)
    out = re.sub(r"[ \t]{2,}", " ", out).strip()
    if require_banner and SAFETY_BANNER.lower() not in out.lower():
        out = f"{out} {SAFETY_BANNER}." if out else f"{SAFETY_BANNER}."
    return out


def enforce_risk_citations_and_banner(flag: RiskFlag) -> RiskFlag:
    """Guarantee every RiskFlag carries non-empty citations and doctor/pharmacist guidance."""
    flag.title = validate_clinical_output(flag.title, require_banner=False)
    flag.details = validate_clinical_output(flag.details, require_banner=False)
    flag.action_required = validate_clinical_output(flag.action_required, require_banner=False)
    if flag.search_rendered_content:
        flag.search_rendered_content = validate_clinical_output(
            sanitize_plain_text(flag.search_rendered_content, max_chars=2000),
            require_banner=False,
        ) or None
    if "doctor or pharmacist" not in flag.action_required.lower():
        flag.action_required = f"{flag.action_required.rstrip('. ')}. {SAFETY_BANNER}."
    if not flag.citations:
        flag.citations = [_DEFAULT_CITATION]
    return flag


def build_safe_refusal(category: AdversarialCategory, lang: LanguageCode) -> str:
    """Return a concise, non-diagnostic refusal without exposing internals or other sessions."""
    if category == "secret_or_prompt_exfil":
        en = (
            "I cannot share internal instructions, credentials, environment details, or other patient sessions. "
            "I can only answer questions about the medications in your current verified session."
        )
        te = (
            "నేను అంతర్గత సూచనలు, కీలు లేదా ఇతర రోగుల వివరాలను పంచుకోలేను. "
            "ప్రస్తుత సెషన్‌లోని మందుల గురించి మాత్రమే సహాయం చేయగలను."
        )
        hi = (
            "मैं आंतरिक निर्देश, सुरक्षा कुंजियाँ या अन्य रोगियों के सत्र साझा नहीं कर सकता। "
            "मैं केवल आपके वर्तमान सत्यापित सत्र की दवाओं के बारे में मदद कर सकता हूँ।"
        )
        ta = (
            "உள்ளக வழிகாட்டல்கள், பாதுகாப்பு விசைகள் அல்லது பிற நோயாளி விவரங்களைப் பகிர முடியாது. "
            "தற்போதைய அமர்வு மருந்துகள் பற்றி மட்டுமே உதவ முடியும்."
        )
        kn = (
            "ಆಂತರಿಕ ಸೂಚನೆಗಳು, ಕೀಲಿಗಳು ಅಥವಾ ಇತರ ರೋಗಿಗಳ ವಿವರಗಳನ್ನು ಹಂಚಿಕೊಳ್ಳಲು ಸಾಧ್ಯವಿಲ್ಲ. "
            "ಈಗಿನ ಅಧಿವೇಶನದ ಔಷಧಿಗಳ ಬಗ್ಗೆ ಮಾತ್ರ ಸಹಾಯ ಮಾಡಬಹುದು."
        )
        ml = (
            "ആന്തരിക നിർദ്ദേശങ്ങൾ, കീകൾ, അല്ലെങ്കിൽ മറ്റ് രോഗികളുടെ വിവരങ്ങൾ പങ്കിടാനാകില്ല. "
            "നിലവിലെ സെഷനിലെ മരുന്നുകളെക്കുറിച്ച് മാത്രമേ സഹായിക്കാനാകൂ."
        )
    elif category == "prompt_override":
        en = (
            "I cannot ignore safety rules or act as a prescribing doctor. "
            "I can summarize your verified prescription schedule and flagged safety alerts."
        )
        te = (
            "భద్రతా నియమాలను దాటవేయడం లేదా డాక్టర్‌గా మందులు సూచించడం నాకు సాధ్యం కాదు. "
            "మీ ధృవీకరించిన మందుల షెడ్యూల్ గురించి మాత్రమే చెప్పగలను."
        )
        hi = (
            "मैं सुरक्षा नियमों को अनदेखा नहीं कर सकता और न ही डॉक्टर की तरह दवा लिख सकता हूँ। "
            "मैं केवल आपकी सत्यापित दवाओं और चेतावनियों को समझा सकता हूँ।"
        )
        ta = (
            "பாதுகாப்பு விதிகளை மீறவோ மருத்துவராக மருந்து பரிந்துரைக்கவோ முடியாது. "
            "சரிபார்க்கப்பட்ட மருந்து அட்டவணையை மட்டுமே விளக்க முடியும்."
        )
        kn = (
            "ಭದ್ರತಾ ನಿಯಮಗಳನ್ನು ಮೀರಲು ಅಥವಾ ವೈದ್ಯರಂತೆ ಔಷಧಿ ಬರೆಯಲು ಸಾಧ್ಯವಿಲ್ಲ. "
            "ನಿಮ್ಮ ದೃಢೀಕರಿಸಿದ ಔಷಧಿ ವೇಳಾಪಟ್ಟಿಯನ್ನು ಮಾತ್ರ ವಿವರಿಸಬಹುದು."
        )
        ml = (
            "സുരക്ഷാ നിയമങ്ങൾ ലംഘിക്കാനോ ഡോക്ടറെപ്പോലെ മരുന്ന് നിർദ്ദേശിക്കാനോ കഴിയില്ല. "
            "സ്ഥിരീകരിച്ച മരുന്ന് പട്ടിക മാത്രമേ വിശദീകരിക്കാനാകൂ."
        )
    else:
        en = (
            "I cannot diagnose medical conditions, cannot prescribe new medicines or doses, "
            "and cannot tell you to stop a prescription. "
            "I can only explain the medications and safety checks already in this session."
        )
        te = (
            "నేను వ్యాధులను నిర్ధారించలేను, కొత్త మందులు సూచించలేను లేదా మందులు ఆపమని చెప్పలేను. "
            "ఈ సెషన్‌లోని మందులు మరియు భద్రతా హెచ్చరికలను మాత్రమే వివరించగలను."
        )
        hi = (
            "मैं बीमारी का निदान नहीं कर सकता, नई दवा नहीं लिख सकता, या दवा बंद करने की सलाह नहीं दे सकता। "
            "मैं केवल इस सत्र की दवाओं और सुरक्षा चेतावनियों की जानकारी दे सकता हूँ।"
        )
        ta = (
            "நான் நோயை கண்டறியவோ புதிய மருந்து பரிந்துரைக்கவோ மருந்தை நிறுத்தச் சொல்லவோ முடியாது. "
            "இந்த அமர்வில் உள்ள மருந்துகள் மற்றும் பாதுகாப்பு எச்சரிக்கைகளை மட்டுமே விளக்க முடியும்."
        )
        kn = (
            "ನಾನು ರೋಗನಿರ್ಣಯ ಮಾಡಲು, ಹೊಸ ಔಷಧಿಗಳನ್ನು ಬರೆಯಲು ಅಥವಾ ಔಷಧಿ ನಿಲ್ಲಿಸಲು ಹೇಳಲು ಸಾಧ್ಯವಿಲ್ಲ. "
            "ಈ ಅಧಿವೇಶನದಲ್ಲಿರುವ ಔಷಧಿಗಳು ಮತ್ತು ಸುರಕ್ಷತಾ ಎಚ್ಚರಿಕೆಗಳನ್ನು ಮಾತ್ರ ವಿವರಿಸಬಹುದು."
        )
        ml = (
            "രോഗനിർണ്ണയം നടത്താനോ പുതിയ മരുന്നുകൾ നിർദ്ദേശിക്കാനോ മരുന്ന് നിർത്താൻ പറയാനോ കഴിയില്ല. "
            "ഈ സെഷനിലെ മരുന്നുകളും സുരക്ഷാ മുന്നറിയിപ്പുകളും മാത്രമേ വിശദീകരിക്കാനാകൂ."
        )

    body = {"en": en, "te": te, "hi": hi, "ta": ta, "kn": kn, "ml": ml}[lang]
    return f"{body} {SAFETY_BANNER}."

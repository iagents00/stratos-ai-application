// The date of an action lives in its own field and is shown as an exact date.
// Words like «mañana» or «el lunes» inside the text stop being true the next day.
const DAY = '(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)';
const MONTH = '(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)';
const NUMBER = '(?:\\d{1,2}(?::\\d{2})?|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)';
const PART = '(?:de\\s+la\\s+(?:mañana|tarde|noche)|en\\s+la\\s+(?:mañana|tarde|noche)|de\\s+la\\s+madrugada|a\\.?\\s?m\\.?|p\\.?\\s?m\\.?|hrs?\\.?|horas?)';
const LEAD = '(?:(?:para|el|este|esta|a|al|en|como|tipo|hoy|y)\\s+)*';

// JavaScript's \b does not know «ñ» or accents: whole words are checked with Unicode letters.
const word = body => new RegExp(`(?<![\\p{L}\\d])${body}(?![\\p{L}\\d])`, 'giu');

const patterns = [
  // «a las tres de la tarde», «tipo 4:30 pm», «a mediodía»
  word(`${LEAD}a\\s+las?\\s+${NUMBER}(?:\\s+y\\s+(?:media|cuarto))?(?:\\s+${PART})?`),
  // A bare «las tres» is a time only with «de la tarde» or «pm»: «las tres opciones» is not.
  word(`${LEAD}las?\\s+${NUMBER}(?:\\s+y\\s+(?:media|cuarto))?\\s+${PART}`),
  word(`${LEAD}${NUMBER}\\s+${PART}`),
  word(`${LEAD}(?:a\\s+)?(?:mediod[ií]a|medianoche)`),
  // «mañana», «pasado mañana», «hoy», «el próximo lunes», «la próxima semana», «el 14 de diciembre»
  word(`${LEAD}pasado\\s+mañana`),
  word(`${LEAD}(?:el\\s+)?(?:pr[oó]ximo\\s+)?${DAY}(?:\\s+\\d{1,2}(?:\\s+de\\s+${MONTH})?)?(?:\\s+(?:pr[oó]ximo|que\\s+viene))?`),
  word(`${LEAD}(?:la\\s+)?(?:pr[oó]xima\\s+semana|semana\\s+que\\s+viene)`),
  word(`${LEAD}(?:el\\s+)?\\d{1,2}\\s+de\\s+${MONTH}`),
  word(`${LEAD}\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?`),
  // «mañana» is a day only when it is not «de la mañana», which the time patterns already took.
  word(`(?<!de\\s+la\\s+|en\\s+la\\s+|la\\s+)${LEAD}(?:mañana|hoy)`),
];

const MEETING = /^(?:agendar|programar|tener|hacer|realizar)\s+(?:un|una|el|la)?\s*(zoom|videollamada|reuni[oó]n|cita|visita|junta|llamada\s+de\s+zoom)\b/i;

export function cleanActionText(text, { meeting = false } = {}) {
  let out = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!out) return '';
  for (const pattern of patterns) out = out.replace(pattern, ' ');
  out = out.replace(/\s+/g, ' ').replace(/\s+([,.;:])/g, '$1')
    .replace(/(?:\s+(?:para|el|la|a|al|en|de|y|con|este|esta|como|tipo))+[\s,.;:—–-]*$/iu, '')
    .replace(/[\s,;:—–-]+$/, '').trim();
  // With its time already set, the meeting itself is the next action: scheduling it is done.
  if (meeting) {
    const m = out.match(MEETING);
    if (m && out.slice(m[0].length).trim() === '') out = m[1].toLowerCase() === 'zoom' ? 'Zoom' : m[1];
  }
  if (!out) return '';
  return out.charAt(0).toUpperCase() + out.slice(1);
}

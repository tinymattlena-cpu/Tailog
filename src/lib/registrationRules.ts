/**
 * ICAO Annex 7 & National Civil/Military Aircraft Registration Format Validator.
 * Used on both backend (to trigger high-precision re-recognition on malformed reads)
 * and frontend (to highlight invalid registrations in red for review).
 */

export interface RegistrationRuleResult {
  valid: boolean;
  reason?: string;
  country?: string;
}

interface PrefixRule {
  prefix: string;
  country: string;
  pattern: RegExp;
  hint: string;
}

const PREFIX_RULES: PrefixRule[] = [
  // China (Mainland / HK / Macau / Taiwan)
  {
    prefix: 'B-',
    country: '中国民航/港澳台',
    pattern: /^B-(?:\d{4}|\d{5}|[HKLM][A-Z]{2}|[0-9]{3}[A-Z]|[0-9]{2}[A-Z]{2}|[0-9][A-Z0-9]{3})$/,
    hint: '须为 B- + 4位数字/混合编号、5位数字(台湾)或3位字母(港澳 B-H/K/L/Mxx)',
  },
  // Germany
  {
    prefix: 'D-',
    country: '德国',
    pattern: /^D-(?:[AEFGHIKLMNOP][A-Z]{3}|\d{4})$/,
    hint: '须为 D- + 4位字母（首字母 A/E/F/G/H/I/K/L/M/N/O/P）或 4位数字',
  },
  // United Kingdom
  {
    prefix: 'G-',
    country: '英国',
    pattern: /^G-[A-Z]{4}$/,
    hint: '须为 G- + 4位字母',
  },
  // France
  {
    prefix: 'F-',
    country: '法国',
    pattern: /^F-[A-Z]{4}$/,
    hint: '须为 F- + 4位字母',
  },
  // Canada
  {
    prefix: 'C-',
    country: '加拿大',
    pattern: /^C-[FGI][A-Z]{3}$/,
    hint: '须为 C-F/G/I + 3位字母',
  },
  // Italy
  {
    prefix: 'I-',
    country: '意大利',
    pattern: /^I-[A-Z]{4}$/,
    hint: '须为 I- + 4位字母',
  },
  // Isle of Man / Guernsey
  {
    prefix: 'M-',
    country: '马恩岛',
    pattern: /^M-[A-Z]{4}$/,
    hint: '须为 M- + 4位字母',
  },
  {
    prefix: '2-',
    country: '根西岛',
    pattern: /^2-[A-Z]{4}$/,
    hint: '须为 2- + 4位字母',
  },
  // Vietnam
  {
    prefix: 'VN-',
    country: '越南',
    pattern: /^VN-(?:[A-Z]\d{3}|\d{3,4})$/,
    hint: '须为 VN- + 1位字母 + 3位数字（如 VN-A897）',
  },
  // Indonesia
  {
    prefix: 'PK-',
    country: '印度尼西亚',
    pattern: /^PK-[A-Z]{3}$/,
    hint: '须为 PK- + 3位字母（如 PK-GPY）',
  },
  // Philippines
  {
    prefix: 'RP-',
    country: '菲律宾',
    pattern: /^RP-[A-Z]\d{3,4}$/,
    hint: '须为 RP- + 1位字母 + 3~4位数字（如 RP-C3341）',
  },
  // Saudi Arabia
  {
    prefix: 'HZ-',
    country: '沙特阿拉伯',
    pattern: /^HZ-[A-Z0-9]{3,5}$/,
    hint: '须为 HZ- + 3~5位字母数字',
  },
  // Russia
  {
    prefix: 'RA-',
    country: '俄罗斯',
    pattern: /^RA-\d{4,5}$/,
    hint: '须为 RA- + 4~5位数字',
  },
  {
    prefix: 'RF-',
    country: '俄罗斯联邦',
    pattern: /^RF-\d{4,5}$/,
    hint: '须为 RF- + 4~5位数字',
  },
  // Oman / Bahrain
  {
    prefix: 'A4O-',
    country: '阿曼',
    pattern: /^A4O-[A-Z]{2,3}$/,
    hint: '须为 A4O- + 2~3位字母',
  },
  {
    prefix: 'A9C-',
    country: '巴林',
    pattern: /^A9C-[A-Z]{2,3}$/,
    hint: '须为 A9C- + 2~3位字母',
  },
  // 2-char hyphenated prefixes with standard 3-letter suffix
  ...([
    ['VH-', '澳大利亚'],
    ['ZK-', '新西兰'],
    ['9V-', '新加坡'],
    ['9M-', '马来西亚'],
    ['HS-', '泰国'],
    ['VT-', '印度'],
    ['A6-', '阿联酋'],
    ['A7-', '卡塔尔'],
    ['SU-', '埃及'],
    ['TC-', '土耳其'],
    ['OH-', '芬兰'],
    ['OY-', '丹麦'],
    ['LN-', '挪威'],
    ['SE-', '瑞典'],
    ['PH-', '荷兰'],
    ['OO-', '比利时'],
    ['OE-', '奥地利'],
    ['HB-', '瑞士'],
    ['EC-', '西班牙'],
    ['EI-', '爱尔兰'],
    ['CS-', '葡萄牙'],
    ['SP-', '波兰'],
    ['OK-', '捷克'],
    ['HA-', '匈牙利'],
    ['YR-', '罗马尼亚'],
    ['LZ-', '保加利亚'],
    ['SX-', '希腊'],
    ['ET-', '埃塞俄比亚'],
    ['ZS-', '南非'],
    ['CC-', '智利'],
    ['LV-', '阿根廷'],
    ['PR-', '巴西'],
    ['PP-', '巴西'],
    ['PT-', '巴西'],
    ['PS-', '巴西'],
    ['XA-', '墨西哥'],
    ['XB-', '墨西哥'],
    ['XC-', '墨西哥'],
    ['4X-', '以色列'],
    ['9H-', '马耳他'],
    ['9K-', '科威特'],
    ['AP-', '巴基斯坦'],
    ['TF-', '冰岛'],
    ['JY-', '约旦'],
    ['OD-', '黎巴嫩'],
    ['OM-', '斯洛伐克'],
    ['YL-', '拉脱维亚'],
    ['ES-', '爱沙尼亚'],
    ['UP-', '哈萨克斯坦'],
    ['UK-', '乌兹别克斯坦'],
    ['UR-', '乌克兰'],
    ['VP-', '百慕大/开曼'],
    ['VQ-', '百慕大/开曼'],
    ['P4-', '阿鲁巴'],
    ['T7-', '圣马力诺'],
    ['5N-', '尼日利亚'],
    ['5Y-', '肯尼亚'],
    ['S2-', '孟加拉国'],
  ] as const).map(([prefix, country]) => ({
    prefix,
    country,
    pattern: new RegExp(`^${prefix.replace('-', '\\-')}[A-Z0-9]{3}$`),
    hint: `须为 ${prefix} + 3位字母/数字`,
  })),
];

// Known non-hyphenated national schemes
const NON_HYPHEN_RULES: Array<{
  country: string;
  match: (reg: string) => boolean;
  validate: (reg: string) => RegistrationRuleResult;
}> = [
  {
    country: '美国',
    match: (reg) => reg.startsWith('N') && !reg.includes('-'),
    validate: (reg) => {
      // US N-numbers: N + 1-5 chars, starts with 1-9, digits before optional 1-2 letters, never I or O
      if (/[IO]/.test(reg.slice(1))) {
        return {
          valid: false,
          country: '美国',
          reason: '美国 N 注册号不能包含易混字母 I 或 O',
        };
      }
      if (!/^N[1-9](?:\d{0,4}|\d{0,3}[A-Z]|\d{0,2}[A-Z]{2})$/.test(reg)) {
        return {
          valid: false,
          country: '美国',
          reason: '美国注册号须为 N + 1~9开头数字 + 最多2位后缀字母（总长2~6位）',
        };
      }
      return { valid: true, country: '美国' };
    },
  },
  {
    country: '日本',
    match: (reg) => reg.startsWith('JA') && !reg.includes('-'),
    validate: (reg) => {
      if (!/^JA(?:\d{4}|\d{3}[A-Z]|\d{2}[A-Z]{2}|\d[A-Z]\d{2})$/.test(reg)) {
        return {
          valid: false,
          country: '日本',
          reason: '日本注册号须为 JA + 4位数字或数字字母组合（如 JA873A / JA01XJ）',
        };
      }
      return { valid: true, country: '日本' };
    },
  },
  {
    country: '韩国',
    match: (reg) => reg.startsWith('HL') && !reg.includes('-'),
    validate: (reg) => {
      if (!/^HL\d{4}$/.test(reg)) {
        return {
          valid: false,
          country: '韩国',
          reason: '韩国注册号须为 HL + 4位数字（如 HL7614）',
        };
      }
      return { valid: true, country: '韩国' };
    },
  },
  {
    country: '德国军机编号',
    match: (reg) => reg.includes('+'),
    validate: (reg) => {
      if (!/^\d{2}\+\d{2}$/.test(reg)) {
        return {
          valid: false,
          country: '军用编号',
          reason: '含 + 号的军机编号须为 2位数字 + 2位数字（如 10+01）',
        };
      }
      return { valid: true, country: '德国军机编号' };
    },
  },
  {
    country: '军用/政务数字编号',
    match: (reg) => /^\d+$/.test(reg),
    validate: (reg) => {
      if (!/^\d{4,6}$/.test(reg)) {
        return {
          valid: false,
          country: '数字机号',
          reason: '纯数字编号长度须为 4~6 位',
        };
      }
      return { valid: true, country: '数字机号' };
    },
  },
];

/**
 * Validates an aircraft registration string against ICAO Annex 7 and national schemes.
 * Returns { valid: true } for '未识别' (handled separately as unrecognized, not malformed).
 */
export function validateAircraftRegistration(rawReg: string | undefined | null): RegistrationRuleResult {
  const reg = (rawReg || '').trim().toUpperCase();
  if (!reg || reg === '未识别') {
    return { valid: true };
  }

  if (reg.length < 2 || reg.length > 12 || !/^[A-Z0-9-+]+$/.test(reg)) {
    return { valid: false, reason: '包含非法字符或长度异常（应为 2~12 位字母/数字/连字符）' };
  }
  if (reg.includes('+')) {
    return /^\d{2}\+\d{2}$/.test(reg)
      ? { valid: true, country: '德国军机编号' }
      : { valid: false, reason: '仅支持德国空军样式 2+2 位军机编号（如 10+01）' };
  }

  // Reject bare aircraft type words mistakenly placed in registration field
  if (/^(BOEING|AIRBUS|CESSNA|COMAC|EMBRAER|B737|B747|B777|B787|A320|A330|A350|A380|UNKNOWN|NONE)$/.test(reg)) {
    return { valid: false, reason: '疑似机型/占位文本误填入注册号' };
  }

  // 1. Check hyphenated national prefix rules
  if (reg.includes('-')) {
    const parts = reg.split('-');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return { valid: false, reason: '注册号连字符格式错误' };
    }
    const prefix = `${parts[0]}-`;
    const matchedRule = PREFIX_RULES.find((r) => r.prefix === prefix);
    if (matchedRule) {
      if (!matchedRule.pattern.test(reg)) {
        return {
          valid: false,
          country: matchedRule.country,
          reason: `不符合${matchedRule.country}注册号规则：${matchedRule.hint}`,
        };
      }
      return { valid: true, country: matchedRule.country };
    }

    // Generic ICAO Annex 7 check for uncommon hyphenated nationality marks (1-3 char prefix + 2-5 char suffix)
    if (/^\d{2}-\d{2}$/.test(reg)) {
      return { valid: true, country: '德国军机编号' };
    }
    if (!/^[A-Z0-9]{1,3}-[A-Z0-9]{2,5}$/.test(reg)) {
      return { valid: false, reason: '不符合 ICAO 连字符注册号结构（前缀1~3位 + 后缀2~5位）' };
    }
    if (parts[0].length === 2 && parts[1].length < 3) {
      return { valid: false, reason: '两位国家前缀的后缀通常不少于 3 位字符（疑似漏读尾字符）' };
    }
    return { valid: true };
  }

  // 2. Check non-hyphenated schemes (N, JA, HL, numeric)
  for (const rule of NON_HYPHEN_RULES) {
    if (rule.match(reg)) {
      return rule.validate(reg);
    }
  }

  // Non-hyphenated registration from other countries (missing hyphen or invalid word)
  if (/^[BDFGIC][A-Z0-9]{3,5}$/.test(reg)) {
    return { valid: false, reason: '缺少国家前缀连字符（如 B- / D- / G- / F- / C-）' };
  }
  if (/^[A-Z0-9]{4,8}$/.test(reg) && /\d/.test(reg)) {
    return { valid: true };
  }
  return { valid: false, reason: '不符合常见国际民航注册号编码规则' };
}

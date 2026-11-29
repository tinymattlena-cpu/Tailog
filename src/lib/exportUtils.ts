import {
  buildStandardFileName,
  computeAircraftAgeLabel,
  type AircraftPhoto,
} from '../types/aviation';

function escapeCsvCell(value: string | number | boolean | undefined): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function triggerDownload(content: string, fileName: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportLogbookCsv(photos: AircraftPhoto[], suffix = 'all') {
  const headers = [
    '记录状态',
    '拍摄日期',
    '拍摄时间',
    '注册号',
    '机型',
    '机族',
    'ICAO代码',
    '制造商',
    '航空公司',
    '航司ICAO',
    '涂装',
    '机龄',
    '出厂/制造日期',
    '首飞日期',
    '出厂序列号(MSN/CN)',
    '生产线号(LN)',
    '发动机',
    'Mode-S(ICAO24)',
    '机场/机位备注',
    '置信度',
    '已人工复核',
    '连拍张数',
    '原始相对路径',
    '原始文件名',
    '同组连拍原片清单',
    '推荐归档文件名',
    '文件格式',
    '相机型号',
    '镜头',
    '焦距',
    '光圈',
    '快门',
    'ISO',
  ];

  const rows = photos.map((p) => {
    const computedAge =
      p.aircraftAgeText || computeAircraftAgeLabel(p.builtDate || p.firstFlightDate, p.capturedDate);
    return [
      p.recordStatus === 'archived' ? '正式归档' : '测试记录',
      p.capturedDate,
      p.capturedAt.replace('T', ' '),
      p.registration,
      p.aircraftModel,
      p.aircraftFamily,
      p.icaoTypeCode,
      p.manufacturer,
      p.airline,
      p.operatorIcao || '',
      p.livery,
      computedAge,
      p.builtDate || '',
      p.firstFlightDate || '',
      p.msn || '',
      p.lineNumber || '',
      p.engines || '',
      p.icaoHex || '',
      p.airportTag,
      p.confidence,
      p.verified ? '是' : '否',
      p.burstCount && p.burstCount > 1 ? p.burstCount : 1,
      p.sourceRelativePath || p.fileName,
      p.fileName,
      p.burstFileNames && p.burstFileNames.length > 0 ? p.burstFileNames.join(' | ') : '',
      buildStandardFileName(p),
      p.fileFormat,
      p.cameraModel || p.cameraMake,
      p.lensModel,
      p.focalLength,
      p.aperture,
      p.shutterSpeed,
      p.iso,
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  // Prefix UTF-8 BOM so Microsoft Excel displays Chinese headers & values cleanly
  const csv = '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
  const today = new Date().toISOString().slice(0, 10);
  triggerDownload(csv, `Tailog_航拍台账_${suffix}_${today}.csv`, 'text/csv;charset=utf-8;');
}

function resolveCollisionSafeTarget(
  folder: string,
  baseName: string,
  usedTargets: Map<string, number>
): string {
  const key = `${folder}/${baseName}`.toLowerCase();
  const seenCount = usedTargets.get(key) || 0;
  usedTargets.set(key, seenCount + 1);
  if (seenCount === 0) return baseName;
  const dotIdx = baseName.lastIndexOf('.');
  const suffix = `_${String(seenCount + 1).padStart(2, '0')}`;
  if (dotIdx <= 0) return `${baseName}${suffix}`;
  return `${baseName.slice(0, dotIdx)}${suffix}${baseName.slice(dotIdx)}`;
}

export function exportRenameScript(photos: AircraftPhoto[], platform: 'windows' | 'unix') {
  const today = new Date().toISOString().slice(0, 10);
  const usedTargets = new Map<string, number>();

  if (platform === 'windows') {
    const lines = [
      '@echo off',
      'chcp 65001 >nul',
      'echo Tailog 批量按拍摄日期与注册号分类重命名脚本（已防多子目录重名冲突）',
      'echo 请将本脚本放在导入时的根目录中双击运行',
      'echo.',
    ];
    for (const photo of photos) {
      const folder = photo.capturedDate || 'UnknownDate';
      const relSrc = (photo.sourceRelativePath || photo.fileName)
        .replace(/"/g, '')
        .replace(/\//g, '\\');
      const dst = resolveCollisionSafeTarget(folder, buildStandardFileName(photo), usedTargets);
      lines.push(`if exist "${relSrc}" (`);
      lines.push(`  if not exist "${folder}" mkdir "${folder}"`);
      lines.push(`  move "${relSrc}" "${folder}\\${dst}"`);
      lines.push(`)`);
    }
    lines.push('echo.');
    lines.push('echo 归档完成！');
    lines.push('pause');
    triggerDownload(lines.join('\r\n'), `Tailog_归档重命名_${today}.bat`, 'text/plain;charset=utf-8;');
  } else {
    const lines = [
      '#!/usr/bin/env bash',
      'set -e',
      '# Tailog 批量按拍摄日期与注册号分类重命名脚本（已防多子目录重名冲突）',
      '# 请在导入时的根目录运行: bash ./Tailog_rename.sh',
      '',
    ];
    for (const photo of photos) {
      const folder = photo.capturedDate || 'UnknownDate';
      const relSrc = (photo.sourceRelativePath || photo.fileName)
        .replace(/\\/g, '/')
        .replace(/'/g, "'\\''");
      const dst = resolveCollisionSafeTarget(folder, buildStandardFileName(photo), usedTargets).replace(
        /'/g,
        "'\\''"
      );
      lines.push(`if [ -f '${relSrc}' ]; then`);
      lines.push(`  mkdir -p '${folder}'`);
      lines.push(`  mv '${relSrc}' '${folder}/${dst}'`);
      lines.push(`fi`);
    }
    lines.push('echo "Tailog 归档完成！"');
    triggerDownload(lines.join('\n'), `Tailog_rename_${today}.sh`, 'text/x-shellscript;charset=utf-8;');
  }
}

export function exportArchiveJsonBackup(photos: AircraftPhoto[]) {
  const today = new Date().toISOString().slice(0, 10);
  const payload = {
    app: 'Tailog',
    version: 2,
    exportedAt: new Date().toISOString(),
    count: photos.length,
    photos,
  };
  triggerDownload(
    JSON.stringify(payload, null, 2),
    `Tailog_图库备份_${today}.json`,
    'application/json;charset=utf-8;'
  );
}

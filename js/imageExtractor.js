/**
 * imageExtractor.js
 * Visual schedule extractor for timetable photos and screenshots.
 * Uses HTML5 Canvas for table grid calibration, color-segmentation detection,
 * optional Tesseract.js OCR for Arabic/English text, and an interactive cell calibration editor.
 */

const ScheduleImageExtractor = (() => {
  const DAYS = ['Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'];
  const ALL_DAYS = ['Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

  /**
   * Loads an image file into an Image object using an object URL (with cleanup).
   */
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const objUrl = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
          URL.revokeObjectURL(objUrl);
          resolve(img);
        };
        img.onerror = () => {
          URL.revokeObjectURL(objUrl);
          reject(new Error('Failed to load image file.'));
        };
        img.src = objUrl;
        return;
      }
      const reader = new FileReader();
      reader.onload = e => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Failed to load image file.'));
        img.src = e.target.result;
      };
      reader.onerror = () => reject(new Error('Failed to read image file.'));
      reader.readAsDataURL(file);
    });
  }

  function colorDist(c1, c2) {
    const dr = c1[0] - c2[0];
    const dg = c1[1] - c2[1];
    const db = c1[2] - c2[2];
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }

  function samplePatchMedian(data, width, height, cx, cy, rx, ry) {
    const offsets = [
      [0, 0],
      [-rx, 0], [rx, 0],
      [0, -ry], [0, ry]
    ];
    const rs = [];
    const gs = [];
    const bs = [];
    for (const [ox, oy] of offsets) {
      const px = Math.round(cx + ox);
      const py = Math.round(cy + oy);
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      const idx = (py * width + px) * 4;
      rs.push(data[idx]);
      gs.push(data[idx + 1]);
      bs.push(data[idx + 2]);
    }
    if (rs.length === 0) return null;
    rs.sort((a, b) => a - b);
    gs.sort((a, b) => a - b);
    bs.sort((a, b) => a - b);
    const mid = Math.floor(rs.length / 2);
    return [rs[mid], gs[mid], bs[mid]];
  }

  /**
   * Analyzes an image canvas to detect colored lecture/lab blocks.
   * Defaults to 6 days (Sat-Thu) x 12 slots (6 periods), overridable via gridBounds.days / gridBounds.slots.
   * Reads image buffer once, uses 5-point median sampling (avoids dark text), detects background
   * dynamically (handles dark-mode screenshots), and splits adjacent differently-colored blocks.
   */
  function autoDetectColoredBlocks(canvas, gridBounds) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');
    const { left, top, width, height } = gridBounds;
    const totalDays = Math.max(1, Math.min(7, parseInt(gridBounds.days, 10) || DAYS.length));
    const totalSlots = Math.max(1, Math.min(16, parseInt(gridBounds.slots, 10) || 12));
    const dayLabels = totalDays === 7 ? ALL_DAYS : DAYS;

    const fullData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const slotWidth = width / totalSlots;
    const dayHeight = height / totalDays;
    const patchRx = Math.max(1, Math.min(6, Math.round(slotWidth * 0.18)));
    const patchRy = Math.max(1, Math.min(6, Math.round(dayHeight * 0.18)));

    // Estimate dominant canvas background from the 4 inner corners of the grid
    const cellColors = [];
    for (let dayIdx = 0; dayIdx < totalDays; dayIdx++) {
      const rowColors = [];
      const dayY = top + dayIdx * dayHeight;
      for (let slot = 1; slot <= totalSlots; slot++) {
        const slotX = left + (slot - 1) * slotWidth;
        const cx = slotX + slotWidth * 0.5;
        const cy = dayY + dayHeight * 0.5;
        rowColors.push(samplePatchMedian(fullData, canvas.width, canvas.height, cx, cy, patchRx, patchRy));
      }
      cellColors.push(rowColors);
    }

    // Most common bucketed RGB across sampled cells approximates the empty-cell background (works for light & dark mode)
    const buckets = new Map();
    for (const row of cellColors) {
      for (const rgb of row) {
        if (!rgb) continue;
        const key = `${Math.round(rgb[0] / 16) * 16},${Math.round(rgb[1] / 16) * 16},${Math.round(rgb[2] / 16) * 16}`;
        const entry = buckets.get(key) || { count: 0, sum: [0, 0, 0] };
        entry.count++;
        entry.sum[0] += rgb[0];
        entry.sum[1] += rgb[1];
        entry.sum[2] += rgb[2];
        buckets.set(key, entry);
      }
    }
    let bgColor = [255, 255, 255];
    let maxBucket = 0;
    for (const entry of buckets.values()) {
      if (entry.count > maxBucket) {
        maxBucket = entry.count;
        bgColor = [
          Math.round(entry.sum[0] / entry.count),
          Math.round(entry.sum[1] / entry.count),
          Math.round(entry.sum[2] / entry.count)
        ];
      }
    }

    const detectedBlocks = [];
    const BG_THRESHOLD = 36;
    const SAME_BLOCK_THRESHOLD = 38;

    for (let dayIdx = 0; dayIdx < totalDays; dayIdx++) {
      const day = dayLabels[dayIdx] || `Day ${dayIdx + 1}`;
      let inBlock = false;
      let blockStartSlot = 1;
      let blockRgb = null;

      const flushBlock = (endSlot) => {
        const dur = endSlot - blockStartSlot + 1;
        detectedBlocks.push({
          day,
          startSlot: blockStartSlot,
          endSlot,
          duration: dur,
          color: `rgb(${blockRgb[0]},${blockRgb[1]},${blockRgb[2]})`,
          group: String.fromCharCode(65 + (detectedBlocks.length % 8)),
          type: dur >= 2 ? 'Lect.' : 'Lab.',
          instructor: ''
        });
      };

      for (let slot = 1; slot <= totalSlots; slot++) {
        const rgb = cellColors[dayIdx][slot - 1];
        if (!rgb) {
          if (inBlock) {
            flushBlock(slot - 1);
            inBlock = false;
            blockRgb = null;
          }
          continue;
        }

        const isNearWhite = rgb[0] > 240 && rgb[1] > 240 && rgb[2] > 240;
        const isBackground = colorDist(rgb, bgColor) < BG_THRESHOLD || (bgColor[0] > 220 && isNearWhite);

        if (!isBackground) {
          if (!inBlock) {
            inBlock = true;
            blockStartSlot = slot;
            blockRgb = rgb;
          } else if (colorDist(rgb, blockRgb) > SAME_BLOCK_THRESHOLD) {
            // Different color adjacent class: split into a separate block
            flushBlock(slot - 1);
            blockStartSlot = slot;
            blockRgb = rgb;
          }
        } else if (inBlock) {
          flushBlock(slot - 1);
          inBlock = false;
          blockRgb = null;
        }
      }

      if (inBlock) {
        flushBlock(totalSlots);
      }
    }

    return detectedBlocks;
  }

  /**
   * Runs OCR on a cropped cell canvas if Tesseract is available.
   */
  async function ocrCell(canvas, bbox) {
    if (typeof Tesseract === 'undefined') {
      return null;
    }
    try {
      const tempCanvas = document.createElement('canvas');
      tempCanvas.width = bbox.width;
      tempCanvas.height = bbox.height;
      const ctx = tempCanvas.getContext('2d');
      ctx.drawImage(
        canvas,
        bbox.x, bbox.y, bbox.width, bbox.height,
        0, 0, bbox.width, bbox.height
      );

      // OCR with English + Arabic
      const result = await Tesseract.recognize(tempCanvas, 'ara+eng', {
        logger: () => {}
      });
      return result.data.text.trim();
    } catch (err) {
      console.warn('OCR cell failed:', err);
      return null;
    }
  }

  return {
    DAYS,
    loadImage,
    autoDetectColoredBlocks,
    ocrCell
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ScheduleImageExtractor;
}

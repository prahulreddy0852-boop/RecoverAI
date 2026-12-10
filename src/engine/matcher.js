const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with',
  'by', 'from', 'is', 'was', 'are', 'were', 'it', 'its', 'this', 'that', 'my', 'i',
  'lost', 'found', 'near', 'around', 'left', 'dropped', 'missing', 'item', 'has', 'have'
]);

const SYNONYM_GROUPS = [
  ['phone', 'smartphone', 'iphone', 'mobile', 'cellphone', 'android', 'galaxy', 'pixel'],
  ['laptop', 'macbook', 'notebook', 'ultrabook', 'chromebook', 'thinkpad'],
  ['earbuds', 'airpods', 'headphones', 'earphones', 'headset', 'buds'],
  ['wallet', 'billfold', 'purse', 'cardholder', 'clutch'],
  ['bag', 'backpack', 'rucksack', 'tote', 'satchel', 'duffel', 'handbag', 'messenger'],
  ['keys', 'keychain', 'keyfob', 'fob', 'keyring', 'lanyard'],
  ['watch', 'smartwatch', 'timepiece', 'applewatch', 'garmin', 'rolex'],
  ['glasses', 'eyeglasses', 'sunglasses', 'spectacles', 'shades', 'rayban'],
  ['bottle', 'flask', 'thermos', 'hydroflask', 'tumbler', 'stanley'],
  ['id', 'passport', 'license', 'badge', 'card', 'studentcard'],
  ['black', 'dark', 'charcoal', 'onyx', 'ebony', 'midnight'],
  ['blue', 'navy', 'cobalt', 'azure', 'indigo', 'teal'],
  ['red', 'crimson', 'maroon', 'burgundy', 'scarlet'],
  ['silver', 'grey', 'gray', 'metallic', 'spacegray', 'aluminum'],
  ['brown', 'tan', 'leather', 'camel', 'chestnut', 'cognac'],
  ['white', 'ivory', 'cream', 'pearl', 'starlight']
];

const SYNONYM_MAP = new Map();
for (const group of SYNONYM_GROUPS) {
  const canonical = group[0];
  for (const word of group) {
    SYNONYM_MAP.set(word, canonical);
  }
}

const CATEGORY_KEYWORDS = {
  electronics: ['phone', 'iphone', 'laptop', 'macbook', 'airpods', 'earbuds', 'headphones', 'ipad', 'tablet', 'charger', 'camera', 'kindle', 'smartwatch', 'switch'],
  wallet: ['wallet', 'purse', 'cardholder', 'billfold', 'cash', 'credit'],
  keys: ['key', 'keys', 'keychain', 'fob', 'keyring', 'lanyard'],
  bag: ['bag', 'backpack', 'rucksack', 'tote', 'handbag', 'luggage', 'suitcase', 'pouch'],
  accessories: ['glasses', 'sunglasses', 'watch', 'ring', 'bracelet', 'necklace', 'umbrella', 'bottle', 'flask'],
  documents: ['passport', 'id', 'license', 'badge', 'folder', 'notebook', 'book'],
  clothing: ['jacket', 'coat', 'hoodie', 'scarf', 'hat', 'cap', 'gloves', 'sweater']
};

const KNOWN_BRANDS = [
  'apple', 'samsung', 'sony', 'bose', 'dell', 'lenovo', 'hp', 'asus', 'google',
  'nike', 'adidas', 'patagonia', 'north face', 'fjallraven', 'herschel', 'samsonite',
  'coach', 'gucci', 'louis vuitton', 'ray-ban', 'rayban', 'oakley', 'hydro flask',
  'hydroflask', 'stanley', 'yeti', 'garmin', 'fitbit', 'casio', 'seiko', 'tumi', 'anker'
];

const KNOWN_COLORS = [
  'black', 'white', 'silver', 'gray', 'grey', 'blue', 'navy', 'red', 'green',
  'yellow', 'orange', 'purple', 'pink', 'brown', 'tan', 'beige', 'gold', 'rose gold'
];

export function tokenize(text = '') {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w))
    .map((w) => SYNONYM_MAP.get(w) || w);
}

export function extractStructuredAttributes({ title = '', description = '', category = '', brand = '', color = '' }) {
  const combined = `${title} ${description} ${brand} ${color}`.toLowerCase();
  const tokens = tokenize(combined);

  let detectedCategory = category && category !== 'other' ? category : 'other';
  if (detectedCategory === 'other') {
    for (const [cat, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
      if (keywords.some((kw) => combined.includes(kw))) {
        detectedCategory = cat;
        break;
      }
    }
  }

  let detectedBrand = brand.trim();
  if (!detectedBrand) {
    const foundBrand = KNOWN_BRANDS.find((b) => combined.includes(b));
    if (foundBrand) detectedBrand = foundBrand;
  }

  let detectedColor = color.trim();
  if (!detectedColor) {
    const foundColor = KNOWN_COLORS.find((c) => combined.includes(c));
    if (foundColor) detectedColor = foundColor;
  }

  const aiTags = Array.from(new Set([
    detectedCategory,
    detectedBrand ? detectedBrand.toLowerCase() : null,
    detectedColor ? (SYNONYM_MAP.get(detectedColor.toLowerCase()) || detectedColor.toLowerCase()) : null,
    ...tokens.slice(0, 8)
  ].filter(Boolean)));

  return {
    category: detectedCategory,
    brand: detectedBrand,
    color: detectedColor,
    ai_tags: aiTags
  };
}

/**
 * Computes image features server-side when raw base64 SVG/PNG/JPEG is provided
 * without pre-computed client canvas features.
 */
export function extractImageFeatures(imageData = '', clientFeatures = null) {
  if (clientFeatures && typeof clientFeatures === 'object' && Array.isArray(clientFeatures.histogram)) {
    return clientFeatures;
  }
  if (!imageData) return {};

  // Lightweight deterministic byte-level signature for uploaded images when canvas features aren't sent
  const base64Part = imageData.includes(',') ? imageData.split(',')[1] : imageData;
  const sample = base64Part.slice(0, 2048);
  const buckets = new Array(12).fill(0);
  for (let i = 0; i < sample.length; i++) {
    buckets[sample.charCodeAt(i) % 12] += 1;
  }
  const total = buckets.reduce((a, b) => a + b, 0) || 1;
  const histogram = buckets.map((v) => Number((v / total).toFixed(4)));

  return {
    histogram,
    hasImage: true,
    byteLength: base64Part.length
  };
}

function cosineSimilarity(vecA = [], vecB = []) {
  if (!vecA.length || !vecB.length || vecA.length !== vecB.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  if (!normA || !normB) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function computeImageScore(itemA, itemB) {
  const featA = itemA.image_features || {};
  const featB = itemB.image_features || {};
  const colorA = SYNONYM_MAP.get((itemA.color || '').toLowerCase()) || (itemA.color || '').toLowerCase();
  const colorB = SYNONYM_MAP.get((itemB.color || '').toLowerCase()) || (itemB.color || '').toLowerCase();

  let colorBonus = 0;
  if (colorA && colorB) {
    colorBonus = colorA === colorB ? 1.0 : 0.15;
  }

  const hasHistA = Array.isArray(featA.histogram) && featA.histogram.length > 0;
  const hasHistB = Array.isArray(featB.histogram) && featB.histogram.length > 0;

  if (hasHistA && hasHistB) {
    const histSim = cosineSimilarity(featA.histogram, featB.histogram);
    let dominantSim = 0.5;
    if (featA.dominantHex && featB.dominantHex) {
      dominantSim = hexColorSimilarity(featA.dominantHex, featB.dominantHex);
    } else if (colorBonus > 0) {
      dominantSim = colorBonus;
    }

    let aspectSim = 1.0;
    if (featA.aspectRatio && featB.aspectRatio) {
      const ratio = Math.min(featA.aspectRatio, featB.aspectRatio) / Math.max(featA.aspectRatio, featB.aspectRatio);
      aspectSim = ratio;
    }

    const score = 0.55 * histSim + 0.30 * dominantSim + 0.15 * aspectSim;
    return Number(Math.min(1, Math.max(0, score)).toFixed(3));
  }

  // Fallback when one or both items have no image uploaded
  if (colorA && colorB) {
    return colorA === colorB ? 0.72 : 0.25;
  }
  return 0.45;
}

function hexToRgb(hex = '') {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return null;
  const num = parseInt(clean, 16);
  if (Number.isNaN(num)) return null;
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function hexColorSimilarity(hexA, hexB) {
  const rgbA = hexToRgb(hexA);
  const rgbB = hexToRgb(hexB);
  if (!rgbA || !rgbB) return 0.5;
  const dist = Math.sqrt(
    (rgbA[0] - rgbB[0]) ** 2 +
    (rgbA[1] - rgbB[1]) ** 2 +
    (rgbA[2] - rgbB[2]) ** 2
  );
  // Max Euclidean distance in RGB space is ~441.67
  return Math.max(0, 1 - dist / 441.67);
}

export function computeTextScore(itemA, itemB) {
  const tokensA = new Set(tokenize(`${itemA.title} ${itemA.description} ${itemA.brand} ${itemA.color} ${(itemA.ai_tags || []).join(' ')}`));
  const tokensB = new Set(tokenize(`${itemB.title} ${itemB.description} ${itemB.brand} ${itemB.color} ${(itemB.ai_tags || []).join(' ')}`));

  if (!tokensA.size || !tokensB.size) return 0;

  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection++;
  }
  const union = new Set([...tokensA, ...tokensB]).size;
  const jaccard = union > 0 ? intersection / union : 0;

  // Overlap coefficient rewards when a concise report is a subset of a detailed report
  const minSize = Math.min(tokensA.size, tokensB.size);
  const overlapCoeff = minSize > 0 ? intersection / minSize : 0;

  let score = 0.5 * jaccard + 0.5 * overlapCoeff;

  if (itemA.category && itemB.category) {
    if (itemA.category === itemB.category && itemA.category !== 'other') {
      score += 0.15;
    } else if (itemA.category !== itemB.category && itemA.category !== 'other' && itemB.category !== 'other') {
      score -= 0.25;
    }
  }

  const brandA = (itemA.brand || '').trim().toLowerCase();
  const brandB = (itemB.brand || '').trim().toLowerCase();
  if (brandA && brandB) {
    if (brandA === brandB) score += 0.18;
    else score -= 0.15;
  }

  return Number(Math.min(1, Math.max(0, score)).toFixed(3));
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function computeLocationScore(itemA, itemB) {
  const hasCoordsA = typeof itemA.latitude === 'number' && typeof itemA.longitude === 'number';
  const hasCoordsB = typeof itemB.latitude === 'number' && typeof itemB.longitude === 'number';

  let geoScore = null;
  let distanceKm = null;
  if (hasCoordsA && hasCoordsB) {
    distanceKm = haversineKm(itemA.latitude, itemA.longitude, itemB.latitude, itemB.longitude);
    // Exponential decay: 0km -> 1.0, 1km -> 0.82, 5km -> 0.37, 15km -> 0.05
    geoScore = Math.exp(-distanceKm / 5.0);
  }

  const locTokensA = new Set(tokenize(itemA.location_name || ''));
  const locTokensB = new Set(tokenize(itemB.location_name || ''));
  let nameOverlap = 0;
  if (locTokensA.size && locTokensB.size) {
    let common = 0;
    for (const t of locTokensA) if (locTokensB.has(t)) common++;
    nameOverlap = common / Math.max(locTokensA.size, locTokensB.size);
  }

  let finalScore;
  if (geoScore !== null) {
    finalScore = 0.75 * geoScore + 0.25 * Math.max(geoScore, nameOverlap);
  } else {
    finalScore = 0.35 + 0.65 * nameOverlap;
  }

  return {
    score: Number(Math.min(1, Math.max(0, finalScore)).toFixed(3)),
    distanceKm: distanceKm !== null ? Number(distanceKm.toFixed(2)) : null
  };
}

export function computeTimeScore(lostItem, foundItem) {
  const lostMs = new Date(lostItem.occurred_at).getTime();
  const foundMs = new Date(foundItem.occurred_at).getTime();
  if (Number.isNaN(lostMs) || Number.isNaN(foundMs)) return { score: 0.5, hoursDiff: null };

  const hoursDiff = (foundMs - lostMs) / (1000 * 60 * 60);

  // Found before lost (beyond a 2-hour clock/estimate grace window) is unlikely
  if (hoursDiff < -24) {
    return { score: 0.05, hoursDiff: Number(hoursDiff.toFixed(1)) };
  }
  if (hoursDiff < -2) {
    return { score: 0.45, hoursDiff: Number(hoursDiff.toFixed(1)) };
  }

  // Found within 0 to 336 hours (14 days) after lost
  const absHours = Math.max(0, hoursDiff);
  const score = Math.exp(-absHours / 168); // 7-day half-scale
  return {
    score: Number(Math.min(1, Math.max(0.1, score)).toFixed(3)),
    hoursDiff: Number(hoursDiff.toFixed(1))
  };
}

/**
 * Evaluates a candidate (lostItem, foundItem) pair across all 4 modalities.
 */
export function evaluateCandidateMatch(lostItem, foundItem) {
  const imageScore = computeImageScore(lostItem, foundItem);
  const textScore = computeTextScore(lostItem, foundItem);
  const loc = computeLocationScore(lostItem, foundItem);
  const time = computeTimeScore(lostItem, foundItem);

  const hasBothImages = Boolean(lostItem.image_data && foundItem.image_data);
  const weights = hasBothImages
    ? { text: 0.35, image: 0.30, location: 0.20, time: 0.15 }
    : { text: 0.45, image: 0.15, location: 0.23, time: 0.17 };

  const overallScore = Number(
    (
      weights.text * textScore +
      weights.image * imageScore +
      weights.location * loc.score +
      weights.time * time.score
    ).toFixed(3)
  );

  return {
    overall_score: overallScore,
    image_score: imageScore,
    text_score: textScore,
    location_score: loc.score,
    time_score: time.score,
    score_breakdown: {
      weights,
      distanceKm: loc.distanceKm,
      hoursDiff: time.hoursDiff,
      categoryMatch: lostItem.category === foundItem.category,
      brandMatch:
        Boolean(lostItem.brand && foundItem.brand) &&
        lostItem.brand.toLowerCase() === foundItem.brand.toLowerCase()
    }
  };
}

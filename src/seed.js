import { getStats } from './db.js';
import { runIngestionAgent } from './agents/workflow.js';

function makeSvgDataUrl(bgColor, iconColor, label, shape = 'rect') {
  const inner =
    shape === 'circle'
      ? `<circle cx="120" cy="85" r="42" fill="${iconColor}" opacity="0.9"/>`
      : `<rect x="72" y="45" width="96" height="80" rx="14" fill="${iconColor}" opacity="0.9"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="170" viewBox="0 0 240 170">
    <rect width="240" height="170" fill="${bgColor}"/>
    ${inner}
    <text x="120" y="150" font-family="system-ui,sans-serif" font-size="13" font-weight="600" fill="#ffffff" text-anchor="middle">${label}</text>
  </svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

export async function seedIfEmpty() {
  const stats = getStats();
  if (stats.totalItems > 0) return false;

  const now = Date.now();
  const hoursAgo = (h) => new Date(now - h * 3600 * 1000).toISOString();

  const demoItems = [
    {
      type: 'lost',
      title: 'Apple AirPods Pro (2nd Gen) in Navy Case',
      description: 'Lost my white Apple AirPods Pro inside a navy blue silicone protective case with a small silver carabiner clip.',
      category: 'electronics',
      brand: 'Apple',
      color: 'Navy',
      hidden_details: 'Engraved initials M.K. inside the lid; small scratch on the bottom near USB-C port',
      image_data: makeSvgDataUrl('#1e293b', '#3b82f6', 'AirPods Pro • Navy Case', 'rect'),
      image_features: {
        dominantHex: '#1e3a8a',
        aspectRatio: 1.41,
        histogram: [0.12, 0.18, 0.45, 0.08, 0.05, 0.04, 0.03, 0.02, 0.01, 0.01, 0.01, 0.0]
      },
      location_name: 'Central Library, 2nd Floor Study Lounge',
      latitude: 37.7749,
      longitude: -122.4194,
      occurred_at: hoursAgo(18),
      reporter_name: 'Maya Kapoor',
      reporter_contact: 'maya.kapoor@example.com'
    },
    {
      type: 'found',
      title: 'White Earbuds in Blue Silicone Case',
      description: 'Found white Apple wireless earbuds in a dark blue silicone case with a metal clip on a study table.',
      category: 'electronics',
      brand: 'Apple',
      color: 'Blue',
      hidden_details: 'Initials M.K. engraved inside charging case lid; minor scuff by charging port',
      image_data: makeSvgDataUrl('#1e293b', '#2563eb', 'Found Earbuds • Blue Case', 'rect'),
      image_features: {
        dominantHex: '#1d4ed8',
        aspectRatio: 1.41,
        histogram: [0.11, 0.19, 0.44, 0.09, 0.05, 0.04, 0.03, 0.02, 0.01, 0.01, 0.01, 0.0]
      },
      location_name: 'Central Library Quiet Zone',
      latitude: 37.7751,
      longitude: -122.4191,
      occurred_at: hoursAgo(14),
      reporter_name: 'Daniel Chen',
      reporter_contact: 'daniel.chen@example.com'
    },
    {
      type: 'lost',
      title: 'Brown Leather Bifold Wallet',
      description: 'Dropped my brown leather Coach wallet while boarding the downtown express bus. Contains transit card and gym pass.',
      category: 'wallet',
      brand: 'Coach',
      color: 'Brown',
      hidden_details: 'Red MetroCard and Planet Fitness tag inside; folded $20 bill in hidden sleeve',
      image_data: makeSvgDataUrl('#451a03', '#b45309', 'Coach Leather Wallet', 'rect'),
      image_features: {
        dominantHex: '#78350f',
        aspectRatio: 1.41,
        histogram: [0.42, 0.25, 0.12, 0.06, 0.05, 0.03, 0.02, 0.02, 0.01, 0.01, 0.01, 0.0]
      },
      location_name: 'Union Station Platform 4',
      latitude: 37.7897,
      longitude: -122.4014,
      occurred_at: hoursAgo(26),
      reporter_name: 'Liam Carter',
      reporter_contact: 'liam.carter@example.com'
    },
    {
      type: 'found',
      title: 'Tan/Brown Leather Wallet at Transit Hub',
      description: 'Picked up a brown Coach bifold wallet near the ticket kiosk at Union Station.',
      category: 'wallet',
      brand: 'Coach',
      color: 'Brown',
      hidden_details: 'Contains a red MetroCard, gym membership tag, and a folded twenty dollar bill',
      image_data: makeSvgDataUrl('#451a03', '#92400e', 'Found Leather Wallet', 'rect'),
      image_features: {
        dominantHex: '#92400e',
        aspectRatio: 1.41,
        histogram: [0.40, 0.26, 0.13, 0.07, 0.04, 0.03, 0.02, 0.02, 0.01, 0.01, 0.01, 0.0]
      },
      location_name: 'Union Station Ticket Kiosk',
      latitude: 37.7899,
      longitude: -122.4011,
      occurred_at: hoursAgo(22),
      reporter_name: 'Sofia Alvarez',
      reporter_contact: 'sofia.alvarez@example.com'
    },
    {
      type: 'lost',
      title: 'Matte Black Hydro Flask 32oz',
      description: 'Left my black 32oz insulated water bottle with national park stickers after evening yoga.',
      category: 'accessories',
      brand: 'Hydro Flask',
      color: 'Black',
      hidden_details: 'Yosemite and Joshua Tree stickers; small dent on the bottom rim',
      image_data: makeSvgDataUrl('#0f172a', '#475569', 'Hydro Flask 32oz', 'circle'),
      image_features: {
        dominantHex: '#1e293b',
        aspectRatio: 1.41,
        histogram: [0.35, 0.30, 0.15, 0.08, 0.04, 0.03, 0.02, 0.01, 0.01, 0.01, 0.0, 0.0]
      },
      location_name: 'Wellness & Rec Center Studio B',
      latitude: 37.7685,
      longitude: -122.4295,
      occurred_at: hoursAgo(8),
      reporter_name: 'Elena Rostova',
      reporter_contact: 'elena.r@example.com'
    }
  ];

  for (const item of demoItems) {
    await runIngestionAgent(item);
  }
  return true;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  await seedIfEmpty();
  console.log('Seeded database:', getStats());
}

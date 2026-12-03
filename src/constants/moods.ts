import type { ThoughtCategory } from '../types/database';

export interface MoodFallback {
  slug: string;
  label: string;
  color_hex: string;
  accent_hex: string;
  description: string;
  sort_order: number;
}

export const MOOD_DEFINITIONS: MoodFallback[] = [
  {
    slug: 'happy',
    label: 'Happy',
    color_hex: '#F3DFC1',
    accent_hex: '#B5844C',
    description: 'Light, warm, and smiling gently.',
    sort_order: 1,
  },
  {
    slug: 'peaceful',
    label: 'Peaceful',
    color_hex: '#DCE8E1',
    accent_hex: '#5D8570',
    description: 'Quiet breath and steady calm.',
    sort_order: 2,
  },
  {
    slug: 'grateful',
    label: 'Grateful',
    color_hex: '#E9DDD0',
    accent_hex: '#8E6D53',
    description: 'Holding onto something tender and good.',
    sort_order: 3,
  },
  {
    slug: 'hopeful',
    label: 'Hopeful',
    color_hex: '#DFD7EB',
    accent_hex: '#7D6A9C',
    description: 'Looking softly toward what comes next.',
    sort_order: 4,
  },
  {
    slug: 'excited',
    label: 'Excited',
    color_hex: '#F1D4CF',
    accent_hex: '#B66A61',
    description: 'Restless sparks of anticipation.',
    sort_order: 5,
  },
  {
    slug: 'confused',
    label: 'Confused',
    color_hex: '#E4DFDA',
    accent_hex: '#7D726B',
    description: 'Thoughts still finding their shape.',
    sort_order: 6,
  },
  {
    slug: 'anxious',
    label: 'Anxious',
    color_hex: '#DED6E3',
    accent_hex: '#7A6482',
    description: 'Carrying a flutter of worry.',
    sort_order: 7,
  },
  {
    slug: 'sad',
    label: 'Sad',
    color_hex: '#D8DEE6',
    accent_hex: '#5F7188',
    description: 'Heavy rain and quiet ache.',
    sort_order: 8,
  },
  {
    slug: 'lonely',
    label: 'Lonely',
    color_hex: '#DFD8DC',
    accent_hex: '#7D6973',
    description: 'Missing closeness or a familiar voice.',
    sort_order: 9,
  },
  {
    slug: 'angry',
    label: 'Angry',
    color_hex: '#E6C8C4',
    accent_hex: '#9A544E',
    description: 'Heat that needed a safe place to land.',
    sort_order: 10,
  },
];

export const THOUGHT_CATEGORIES: ThoughtCategory[] = [
  'Life',
  'Friendship',
  'Love',
  'Growth',
  'Memories',
  'Dreams',
  'Random Thoughts',
  'Poetry',
  'Gratitude',
];

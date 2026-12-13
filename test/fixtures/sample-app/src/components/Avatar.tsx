import { memo } from 'react';
import { Image } from 'react-native';
import type { User } from '@/models/types';

const Avatar = memo(function Avatar({ user }: { user: User }) {
  return <Image source={{ uri: `https://example.com/${user.id}.png` }} />;
});

export default Avatar;

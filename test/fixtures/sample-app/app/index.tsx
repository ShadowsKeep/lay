import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { Avatar, Button, Card } from '@/components';
import { useCounter } from '@/hooks/useCounter';
import { formatName, slugify } from '@/services';
import type { User } from '@/models/types';
import { Role } from '@/models/types';

const demoUser: User = { id: 'u1', createdAt: new Date(0), name: 'Ada', email: 'ada@example.com', role: Role.Admin };

export default function HomeScreen() {
  const router = useRouter();
  const { count, increment } = useCounter(1);
  const title = formatName(demoUser);
  return (
    <View>
      <Avatar user={demoUser} />
      <Card title={title} onOpen={() => router.push(`/profile/${slugify(demoUser.name)}`)} />
      <Button label={`Clicked ${count}`} onPress={increment} />
    </View>
  );
}

import { useLocalSearchParams } from 'expo-router';
import { Text } from 'react-native';
import { fetchUser } from '@/services/api';

export default function ProfileScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  void fetchUser(String(id));
  return <Text>{id}</Text>;
}

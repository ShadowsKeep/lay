import { Text, View } from 'react-native';
import { formatName } from '@/services';
import { UserModel } from '@/models/User';
import { Role } from '@/models/types';

const model = new UserModel({ id: 's1', createdAt: new Date(0), name: 'Sam', email: 'sam@example.com', role: Role.Member });

export default function SettingsScreen() {
  const label = formatName({ id: model.id, createdAt: model.createdAt, name: 'Sam', email: 'sam@example.com', role: Role.Member });
  return (
    <View>
      <Text>{label}</Text>
      <Text>{model.isAdmin ? 'admin' : model.serialize()}</Text>
    </View>
  );
}

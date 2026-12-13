import { Text, View } from 'react-native';
import { Button } from './Button';

export const Card = ({ title, onOpen }: { title: string; onOpen: () => void }) => (
  <View>
    <Text>{title}</Text>
    <Button label="Open" onPress={onOpen} />
  </View>
);

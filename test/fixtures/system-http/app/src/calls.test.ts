import axios from 'axios';

export const probe = () => axios.get('https://only-in-tests.example.com');

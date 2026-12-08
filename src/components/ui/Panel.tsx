import React from 'react';
import { Card, type CardProps } from './Card';

export const Panel: React.FC<CardProps> = ({ subtle = true, ...rest }) => (
  <Card subtle={subtle} {...rest} />
);

import {fireEvent, render, screen} from '@testing-library/react-native';
import React from 'react';
import {parseWeightInput, WeightForm} from '../src/features/weight/WeightForm';
import {StateView} from '../src/ui/StateView';

describe('parseWeightInput', () => {
  it('accepts valid input and normalizes to UTC noon', async () => {
    const r = parseWeightInput('72,54', '2026-09-21');
    expect('draft' in r && r.draft).toEqual({value: 72.5, measuredAt: Date.UTC(2026, 8, 21, 12)});
  });
  it.each([
    ['', '2026-09-21'],
    ['abc', '2026-09-21'],
    ['5', '2026-09-21'],
    ['72', '21/09/2026'],
    ['72', '2026-02-31'],
    ['72', '2999-01-01'],
  ])('rejects %p / %p', (v, d) => {
    expect('error' in parseWeightInput(v, d)).toBe(true);
  });
});

describe('WeightForm', () => {
  it('shows a validation error and does not submit bad data', async () => {
    const onSubmit = jest.fn();
    await render(<WeightForm visible onCancel={() => {}} onSubmit={onSubmit} />);
    await fireEvent.changeText(screen.getByTestId('weight-input'), 'nope');
    await fireEvent.press(screen.getByTestId('save-btn'));
    expect(screen.getByTestId('form-error')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('submits a parsed draft', async () => {
    const onSubmit = jest.fn();
    await render(<WeightForm visible onCancel={() => {}} onSubmit={onSubmit} />);
    await fireEvent.changeText(screen.getByTestId('weight-input'), '72.5');
    await fireEvent.changeText(screen.getByTestId('date-input'), '2026-09-21');
    await fireEvent.press(screen.getByTestId('save-btn'));
    expect(onSubmit).toHaveBeenCalledWith({value: 72.5, measuredAt: Date.UTC(2026, 8, 21, 12)});
  });

  it('offers delete only when editing', async () => {
    const {rerender} = await render(<WeightForm visible onCancel={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByTestId('delete-btn')).toBeNull();
    await rerender(<WeightForm visible initial={{value: 70, measuredAt: Date.UTC(2026, 0, 1)}} onCancel={() => {}} onSubmit={() => {}} onDelete={() => {}} />);
    expect(screen.getByTestId('delete-btn')).toBeTruthy();
  });
});

describe('StateView', () => {
  it('renders error with a retry action', async () => {
    const onAction = jest.fn();
    await render(<StateView kind="error" message="boom" actionLabel="Try again" onAction={onAction} />);
    await fireEvent.press(screen.getByText('Try again'));
    expect(onAction).toHaveBeenCalled();
    expect(screen.getByText('boom')).toBeTruthy();
  });
});

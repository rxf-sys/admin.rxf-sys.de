import { Component, type ReactNode } from 'react';
import ui from '../ui/ui.module.css';

/** Keeps a failing widget or page of a plugin from taking the app down. */
export class PluginBoundary extends Component<{ message: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? <p className={ui.muted}>{this.props.message}</p> : this.props.children;
  }
}

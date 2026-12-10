import React from 'react';
import {
  Clapperboard,
  FileText,
  Film,
  Flag,
  GitBranch,
  ImagePlus,
  LayoutDashboard,
  Mic,
  Play,
  Repeat,
  ScanSearch,
  Sparkles,
  Wand2,
  Workflow,
} from 'lucide-react';

export function renderModuleIcon(iconName: string, size = 14, className?: string): React.ReactNode {
  const props = { size, className, strokeWidth: 1.9 };
  switch (iconName) {
    case 'Play':
      return <Play {...props} />;
    case 'Flag':
      return <Flag {...props} />;
    case 'GitBranch':
      return <GitBranch {...props} />;
    case 'Repeat':
      return <Repeat {...props} />;
    case 'Sparkles':
      return <Sparkles {...props} />;
    case 'FileText':
      return <FileText {...props} />;
    case 'Mic':
      return <Mic {...props} />;
    case 'ImagePlus':
      return <ImagePlus {...props} />;
    case 'Clapperboard':
      return <Clapperboard {...props} />;
    case 'ScanSearch':
      return <ScanSearch {...props} />;
    case 'Wand2':
      return <Wand2 {...props} />;
    case 'LayoutDashboard':
      return <LayoutDashboard {...props} />;
    case 'Film':
      return <Film {...props} />;
    default:
      return <Workflow {...props} />;
  }
}

<?php

declare(strict_types=1);

namespace Drupal\aia;

/**
 * Resolves AIA language from the public /aia and /eia paths.
 */
final class AiaPath {

  /**
   * Returns fr for /eia paths and en for every other AIA entry.
   */
  public static function langcodeFromPath(string $path): string {
    $parts = explode('/', trim($path, '/'));
    if (isset($parts[0]) && in_array($parts[0], ['en', 'fr'], TRUE)) {
      array_shift($parts);
    }

    return ($parts[0] ?? '') === 'eia' ? 'fr' : 'en';
  }

  /**
   * Whether the public path is the French /eia assessment.
   */
  public static function isFrenchPath(string $path): bool {
    return self::langcodeFromPath($path) === 'fr';
  }

}
